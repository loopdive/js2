// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Whether the global object a script-level `this` (or `globalThis`) evaluates to, or a sloppy function's `this` that
 * may be the global object (OrdinaryCallBindThis of an `undefined` receiver), reaches code that can read any of its
 * own keys: an alias (`var g = this`, `return this`, `f(this)`), a method call through it (the method receives it as
 * its receiver) or a computed key. `script-var-properties.ts` then makes every Script var a property of the global
 * object, since no syntactic key list bounds what the escaped object observes.
 *
 * A use that reads only the key it spells (`this.x`, `"x" in this`, `Object.getOwnPropertyDescriptor(this, "x")`), a
 * comparison, `instanceof` (it reads the prototype chain only) and `typeof` read no key the source does not name next
 * to it; the caller observes those keys itself.
 */
import { outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { literalFieldName } from "./fnctor-field-writes.js";

/** Whether `node` is a `this` whose function code may bind the global object (a function, not a method or class). */
export function mayBeGlobalFunctionThis(node: ts.Node): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (ts.isClassLike(parent)) return false;
    if (ts.isFunctionLike(parent) && !ts.isArrowFunction(parent))
      return ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent);
  }
  return false;
}

/** The static calls that read only the key their second argument spells (`script-var-properties.ts` observes it). */
const KEYED_STATICS = new Set(["getOwnPropertyDescriptor", "defineProperty", "hasOwn"]);

/** Whether the object `node` evaluates to (the global object) escapes at its use; see the module comment. */
export function globalObjectEscapesAt(node: ts.Expression): boolean {
  const operand = outermostParenthesized(node);
  const site = operand.parent;
  if (ts.isPropertyAccessExpression(site) || ts.isElementAccessExpression(site)) {
    if (site.expression !== operand || literalFieldName(site) === undefined) return true;
    const member = outermostParenthesized(site);
    return ts.isCallExpression(member.parent) && member.parent.expression === member;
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
  if (ts.isCallExpression(site) && site.arguments[0] === operand) {
    const callee = skipOuterExpressions(site.expression);
    const key = site.arguments[1];
    return !(
      ts.isPropertyAccessExpression(callee) &&
      KEYED_STATICS.has(callee.name.text) &&
      key !== undefined &&
      ts.isStringLiteralLike(skipOuterExpressions(key))
    );
  }
  return true;
}
