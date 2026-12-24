// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Whether the global object a script-level `this` (or `globalThis`) evaluates to, or a sloppy function's `this` that
 * may be the global object (OrdinaryCallBindThis of an `undefined` receiver), reaches code that can read any of its
 * own keys: an alias (`var g = this`, `return this`, `f(this)`), a call of an inherited `Object.prototype` method
 * through it (`this.hasOwnProperty(k)`: a built-in, so no source `this` of its own observes the receiver) or a
 * computed key. `script-var-properties.ts` then makes every Script var a property of the global object, since no
 * syntactic key list bounds what the escaped object observes. A source method called through it (`this.get()`)
 * receives it as its own `this`, which this module judges where that function spells it.
 *
 * A use that reads only the key it spells (`this.x`, `"x" in this`, `Object.getOwnPropertyDescriptor(this, "x")`), a
 * comparison, `instanceof` (it reads the prototype chain only) and `typeof` read no key the source does not name next
 * to it; the caller observes those keys itself.
 */
import { isStrictFunction } from "../../shared/is-strict-function.js";
import { outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { OBJECT_PROTOTYPE_KEYS } from "../program/builtin-prototype-keys.js";

/**
 * Whether `node` is a `this` whose sloppy function code may bind the global object: a function or an object literal's
 * method or accessor (an inherited one receives the global object), never a class member or strict code.
 */
export function mayBeGlobalFunctionThis(node: ts.Node): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (ts.isClassLike(parent)) return false;
    if (ts.isFunctionLike(parent) && !ts.isArrowFunction(parent))
      return (
        (ts.isFunctionDeclaration(parent) ||
          ts.isFunctionExpression(parent) ||
          ts.isObjectLiteralExpression(parent.parent)) &&
        !isStrictFunction(parent as ts.FunctionLikeDeclaration, false)
      );
  }
  return false;
}

/** (#8897) Whether `node` is the `this` of a sloppy function called where it is written: surely the global object. */
export function isCalledFunctionThis(node: ts.Node): boolean {
  if (!mayBeGlobalFunctionThis(node)) return false;
  const fn = ts.findAncestor(node.parent, (parent) => ts.isFunctionLike(parent) && !ts.isArrowFunction(parent))!;
  if (!ts.isFunctionExpression(fn)) return false;
  const callee = outermostParenthesized(fn);
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

/** The `Object` statics that read only the key their second argument spells (`script-var-properties.ts` observes it). */
export const KEYED_OBJECT_STATICS: ReadonlySet<string> = new Set([
  "getOwnPropertyDescriptor",
  "defineProperty",
  "hasOwn",
]);

/** Whether the object `node` evaluates to (the global object) escapes at its use; see the module comment. */
export function globalObjectEscapesAt(
  node: ts.Expression,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
): boolean {
  const operand = outermostParenthesized(node);
  const site = operand.parent;
  if (ts.isPropertyAccessExpression(site) || ts.isElementAccessExpression(site)) {
    const key = literalFieldName(site);
    if (site.expression !== operand || key === undefined) return true;
    const member = outermostParenthesized(site);
    const invoked =
      (ts.isCallExpression(member.parent) && member.parent.expression === member) ||
      (ts.isTaggedTemplateExpression(member.parent) && member.parent.tag === member);
    return invoked && OBJECT_PROTOTYPE_KEYS.has(key);
  }
  if (ts.isBinaryExpression(site)) {
    const operator = site.operatorToken.kind;
    if (operator === ts.SyntaxKind.InKeyword)
      return site.right !== operand || !ts.isStringLiteralLike(skipOuterExpressions(site.left));
    return !(
      operator === ts.SyntaxKind.InstanceOfKeyword ||
      operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      operator === ts.SyntaxKind.EqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsToken
    );
  }
  if (ts.isTypeOfExpression(site) || ts.isExpressionStatement(site)) return false;
  if (ts.isCallExpression(site) && site.arguments[0] === operand) return !readsOnlySpelledKey(site, isPristineGlobal);
  return true;
}

/**
 * Whether `call` is a pristine `Object` static of {@link KEYED_OBJECT_STATICS} with a literal key whose result is no
 * alias of its first argument (`Object.defineProperty` returns it: only a discarded result is no alias).
 */
function readsOnlySpelledKey(
  call: ts.CallExpression,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
): boolean {
  const callee = skipOuterExpressions(call.expression);
  const key = call.arguments[1];
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    isPristineGlobal(callee.expression) &&
    KEYED_OBJECT_STATICS.has(callee.name.text) &&
    key !== undefined &&
    ts.isStringLiteralLike(skipOuterExpressions(key)) &&
    (callee.name.text !== "defineProperty" || ts.isExpressionStatement(outermostParenthesized(call).parent))
  );
}
