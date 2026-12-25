// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, or as a member of a script's `this`
 * (`this.Map`) or (#9132) of a name the program gives the object (`root.Map`). A member read of `globalThis` stores
 * none: (#9345) it is the built-in unless a source writes the key (`unchangedGlobalMember`). Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores these on its global object, (#8762) and the built-ins the program writes. The set decides coverage,
 * not correctness: a name it misses (a parameter that takes the object, a composed name) is not stored, so an access of
 * it still stops at the object's named row (`unmodelled:%GlobalObject%`, which names the object, not the key). Which
 * names the program writes, and which a bare reference reads from the object, is `builtin-global-binding.ts`'s answer.
 *
 * (#8781) The other realms of a program that makes some are copies of its own, so its realm also stores the names
 * another realm's global object may be asked for.
 */
import { namedValue, outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";
import { makesRealms } from "./realm-entry.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` is a Script's top-level `this`. */
const isScriptThis = (node: ts.Expression): boolean => topLevelThis(skipOuterExpressions(node)) === "script";

/** Whether `node` spells the global object: `globalThis`, or a Script's top-level `this`. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || isScriptThis(object);
}

/** Whether `node` is `Function("return this")()`, the idiom that asks for the global object in any code. */
const callsReturnThis = (node: ts.Expression): boolean => {
  const made = ts.isCallExpression(node) && skipOuterExpressions(node.expression);
  if (!made || !(ts.isCallExpression(made) || ts.isNewExpression(made))) return false;
  const [body, ...rest] = made.arguments ?? [];
  return (
    ts.isIdentifier(made.expression) &&
    made.expression.text === "Function" &&
    !!body &&
    ts.isStringLiteralLike(body) &&
    /^\s*return\s+this\s*;?\s*$/.test(body.text) &&
    rest.length === 0
  );
};

/**
 * (#9132) The names `source` gives the global object: `var root = freeSelf || Function("return this")()`, and from there
 * `context = context == null ? root : …`. By spelling, whatever scope each stands in: a built-in stored for a name that
 * is something else there is never read.
 */
function globalObjectNames(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const mayBeGlobalObject = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (ts.isConditionalExpression(node)) return mayBeGlobalObject(node.whenTrue) || mayBeGlobalObject(node.whenFalse);
    if (ts.isBinaryExpression(node) && ANSWERS_AN_OPERAND.has(node.operatorToken.kind))
      return mayBeGlobalObject(node.left) || mayBeGlobalObject(node.right);
    return (ts.isIdentifier(node) && names.has(node.text)) || spellsGlobalObject(node) || callsReturnThis(node);
  };
  const visit = (node: ts.Node): void => {
    const [name, value] = namedValue(node) ?? [];
    if (name && value && mayBeGlobalObject(value)) names.add(name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

const ANSWERS_AN_OPERAND: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** (#9345) Whether the member `node` is asked of its object: it is called there (`globalThis.String(1)`) or optional. */
const asksItsObject = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
  const use = outermostParenthesized(node);
  return node.questionDotToken !== undefined || (ts.isCallExpression(use.parent) && use.parent.expression === use);
};

/**
 * The literal keys `node` uses with the global object: a call that takes both, a member of a script's `this`
 * or of one of its `names`, (#9345) a member the object itself is asked for, or a pattern that takes the object apart (`const { Map } = globalThis`).
 */
function keysBesideGlobalObject(node: ts.Node, names: ReadonlySet<string>): readonly string[] {
  const isNamed = (object: ts.Expression) => ts.isIdentifier(object) && names.has(object.text);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const object = skipOuterExpressions(node.expression);
    const isAsked = isNamed(object) || isScriptThis(object) || (spellsGlobalObject(object) && asksItsObject(node));
    const key = isAsked ? literalFieldName(node) : undefined;
    return key === undefined ? [] : [key];
  }
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
    const object = skipOuterExpressions(node.initializer);
    if (!isNamed(object) && !spellsGlobalObject(object)) return [];
    return node.name.elements.flatMap(({ propertyName, name }) => {
      const key = propertyName ?? name;
      return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? [key.text] : [];
    });
  }
  if (!ts.isCallExpression(node)) return [];
  const operands = node.arguments.map(skipOuterExpressions);
  if (!operands.some((operand) => spellsGlobalObject(operand) || isNamed(operand))) return [];
  return operands.flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : []));
}

const isMemberOfAnotherObject = (name: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(name.parent) &&
  name.parent.name === name &&
  !spellsGlobalObject(name.parent.expression);

/** Whether code below `node` reads a member by the `name` of another value. */
const readsComposedName = (node: ts.Node): boolean =>
  (ts.isElementAccessExpression(node) &&
    ts.isPropertyAccessExpression(node.argumentExpression) &&
    node.argumentExpression.name.text === "name") ||
  ts.forEachChild(node, readsComposedName) === true;

/**
 * The names {@link keysBesideGlobalObject} finds (`byKey`), and (#8781) in a program that makes realms those it may
 * read off another realm's global object (`otherRealm`), an object it cannot tell from any other: every member name
 * read off something else than its own global object (`$262.createRealm().global.Map`), and where it reads a member by
 * a name it composes (`other[TA.name]`), every name the program spells.
 */
export function globalNamesByKey(sourceFiles: readonly ts.SourceFile[]): {
  readonly byKey: ReadonlySet<string>;
  readonly otherRealm: ReadonlySet<string>;
} {
  const byKey = new Set<string>();
  const otherRealm = new Set<string>();
  const realms = makesRealms(sourceFiles);
  const composes = realms && sourceFiles.some(readsComposedName);
  for (const source of sourceFiles) {
    // A source that spells no global object passes no key beside it.
    if (!realms && !/this|globalThis|\\/.test(source.text)) continue;
    const objects = globalObjectNames(source);
    const visit = (node: ts.Node): void => {
      for (const key of keysBesideGlobalObject(node, objects)) if (HELD_GLOBALS.has(key)) byKey.add(key);
      if (realms && ts.isIdentifier(node) && HELD_GLOBALS.has(node.text))
        if (composes || isMemberOfAnotherObject(node)) otherRealm.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { byKey, otherRealm };
}
