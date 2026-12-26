// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, or as a member of a script's `this`
 * (`this.Map`) or (#9132) of a name the program gives the object (`root.Map`). A member read of `globalThis` stores
 * none: (#9345) it is the built-in unless a source writes the key (`unchangedGlobalMember`). Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores these on its global object, (#8762) and the built-ins the program writes, but (#8897) not a name the
 * Script declares: its property is the declaration's. For any other name the set decides coverage, not correctness: a
 * name it misses (a parameter that takes the object, a composed name) is not stored, so an access of it still stops at
 * the object's named row (`unmodelled:%GlobalObject%`, which names the object, not the key). Which names the program
 * writes or declares, and which a bare reference reads from the object, is `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for a Script's own functions.
 *
 * (#8781) The other realms of a program that makes some are copies of its own, so its realm also stores the names
 * another realm's global object may be asked for ({@link namesOfOtherRealms}).
 */
import { namedValue, outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";
import { globalFunctionThisBinder } from "./global-object-escape.js";
import { makesRealms } from "./realm-entry.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` is a Script's top-level `this`. */
const isScriptThis = (node: ts.Expression): boolean => topLevelThis(skipOuterExpressions(node)) === "script";

/** Whether `node` spells the global object: `globalThis`, or the `this` of a Script's top level. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || isScriptThis(object);
}

/**
 * The keys a node spells beside the expressions `objects`, any of which may be the global object; (#9603) `"every"` where
 * it reads the value of every enumerable key.
 */
interface SpelledKeys {
  readonly keys: readonly string[] | "every";
  readonly objects: readonly ts.Expression[];
}

/** The literal arguments of a call, each beside the others: `verify(this, "Map")`. */
export const argumentKeys = (node: ts.Node): SpelledKeys | undefined =>
  ts.isCallExpression(node)
    ? {
        keys: node.arguments
          .map(skipOuterExpressions)
          .flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : [])),
        objects: node.arguments,
      }
    : undefined;

/** The key of a member access: `globalThis.f`, `this["f"]`. */
export function memberKey(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const key = literalFieldName(node);
  return key === undefined ? undefined : { keys: [key], objects: [node.expression] };
}

/** (#9345) Whether the member `node` is asked of its object: it is called there (`globalThis.String(1)`) or optional. */
const asksItsObject = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
  const use = outermostParenthesized(node);
  return node.questionDotToken !== undefined || (ts.isCallExpression(use.parent) && use.parent.expression === use);
};

/**
 * The key of a member access of a script's `this` (`this.Map`), of (#9132) a name the program gives the object
 * (`root.Map`), or (#9345) of the object itself where the member is asked of it.
 */
export function askedMemberKey(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const object = node.expression;
  return spellsGlobalObject(object) && !isScriptThis(object) && !asksItsObject(node) ? undefined : memberKey(node);
}

/** (#9345) The keys of a pattern that takes an object apart: `const { Map } = globalThis`. */
export function patternKeys(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isVariableDeclaration(node) || !ts.isObjectBindingPattern(node.name) || !node.initializer) return undefined;
  const keys = node.name.elements.map(({ propertyName, name }) => propertyName ?? name);
  return {
    keys: keys.flatMap((key) => (ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? [key.text] : [])),
    objects: [node.initializer],
  };
}

/**
 * (#9603) The calls that list the enumerable own keys of an argument, by callee: the argument's position, and whether
 * they read the value of each key too.
 */
const ENUMERATING_CALLS: ReadonlyMap<string, { readonly argument: number; readonly readsValues: boolean }> = new Map([
  ["Object.keys", { argument: 0, readsValues: false }],
  ["Object.defineProperties", { argument: 1, readsValues: true }],
  ["Object.create", { argument: 1, readsValues: true }],
  ["JSON.stringify", { argument: 0, readsValues: true }],
]);

/** (#9603) The argument whose enumerable own keys a call of {@link ENUMERATING_CALLS} lists. */
function enumeratedArgument(
  node: ts.Node,
): { readonly object: ts.Expression; readonly readsValues: boolean } | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = skipOuterExpressions(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return undefined;
  const call = ENUMERATING_CALLS.get(callee.expression.text + "." + callee.name.text);
  const object = call && node.arguments[call.argument];
  return object && { object, readsValues: call.readsValues };
}

/** (#9603) The object of `Object.defineProperties(o, object)`, `Object.create(p, object)`, `JSON.stringify(object)`. */
export function everyValueRead(node: ts.Node): SpelledKeys | undefined {
  const call = enumeratedArgument(node);
  return call?.readsValues ? { keys: "every", objects: [call.object] } : undefined;
}

/** The names in the body of a `with` over the object, which read it before their own bindings. */
export function withBodyNames(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isWithStatement(node)) return undefined;
  const keys: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child)) keys.push(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node.statement);
  return { keys, objects: [node.expression] };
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

const ANSWERS_AN_OPERAND: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/**
 * (#9132) Whether an expression may be the global object: one that spells it, or a name `sources` give it
 * (`var root = freeSelf || Function("return this")()`, and from there `context = context == null ? root : …`), or
 * (#9575) the call of a function declaration that returns one. A name is found by its binding, or by its text where the
 * checker resolves none.
 */
function globalObjectTest(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): (node: ts.Expression) => boolean {
  const holders = new Set<ts.Symbol | string>();
  /** The functions that may answer the object. */
  const makers = new Set<ts.Symbol | string>();
  // By scope: where a function and a `var` share a name, the checker gives the `var`'s own node another symbol.
  const bindingOf = (name: ts.Identifier): ts.Symbol | string =>
    checker.resolveName(name.text, name, ts.SymbolFlags.Value, false) ?? name.text;
  const add = (names: Set<ts.Symbol | string>, name: ts.Identifier) => names.add(name.text).add(bindingOf(name));
  const isNamed = (names: ReadonlySet<ts.Symbol | string>, node: ts.Node): boolean =>
    ts.isIdentifier(node) && names.has(node.text) && names.has(bindingOf(node));
  const mayBeGlobalObject = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (ts.isConditionalExpression(node)) return mayBeGlobalObject(node.whenTrue) || mayBeGlobalObject(node.whenFalse);
    if (ts.isBinaryExpression(node) && ANSWERS_AN_OPERAND.has(node.operatorToken.kind))
      return mayBeGlobalObject(node.left) || mayBeGlobalObject(node.right);
    if (ts.isCallExpression(node) && isNamed(makers, skipOuterExpressions(node.expression))) return true;
    return isNamed(holders, node) || spellsGlobalObject(node) || callsReturnThis(node);
  };
  const visit = (node: ts.Node): void => {
    const [name, value] = namedValue(node) ?? [];
    if (name && value && mayBeGlobalObject(value)) add(holders, name);
    if (ts.isReturnStatement(node) && node.expression && mayBeGlobalObject(node.expression)) {
      const maker = ts.findAncestor(node, opensVarScope);
      if (maker && ts.isFunctionDeclaration(maker) && maker.name) add(makers, maker.name);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return mayBeGlobalObject;
}

/** Without one of these texts a source spells neither the object nor a name of its own for it. */
const spellingGlobalObject = (sourceFiles: readonly ts.SourceFile[]): readonly ts.SourceFile[] =>
  sourceFiles.filter((source) => /this|globalThis|\\/.test(source.text));

/**
 * (#9603) Whether a call of the sources lists the enumerable own keys of the global object or a name they give it, which
 * the realm then reads from the object's key table, of a sloppy function's `this` or of a parameter where a call passes
 * the object. An argument that takes it otherwise (an object's property) is missed, and the walk stops at the object's
 * named row, as any walk of it did before.
 */
export function enumeratesGlobalObject(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): boolean {
  const sources = spellingGlobalObject(sourceFiles);
  const mayBeGlobalObject = globalObjectTest(checker, sources);
  const isParameter = (node: ts.Expression): boolean =>
    ts.isIdentifier(node) &&
    checker.resolveName(node.text, node, ts.SymbolFlags.Value, false)?.valueDeclaration?.kind ===
      ts.SyntaxKind.Parameter;
  const arguments_: ts.Expression[] = [];
  const enumerated: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) arguments_.push(...(node.arguments ?? []));
    const call = enumeratedArgument(node);
    if (call) enumerated.push(skipOuterExpressions(call.object));
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  const passed = arguments_.some(mayBeGlobalObject);
  return enumerated.some(
    (object) =>
      mayBeGlobalObject(object) || globalFunctionThisBinder(object) !== undefined || (passed && isParameter(object)),
  );
}

/** The names of `eligible` that the sources spell, by `rules`, beside the global object or a name they give it. */
export function namesBesideGlobalObject(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  eligible: Pick<ReadonlySet<string>, "has" | "keys">,
  ...rules: readonly ((node: ts.Node) => SpelledKeys | undefined)[]
): ReadonlySet<string> {
  const sources = spellingGlobalObject(sourceFiles);
  const mayBeGlobalObject = globalObjectTest(checker, sources);
  const spelled = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const rule of rules) {
      const { keys = [], objects = [] } = rule(node) ?? {};
      const names = keys === "every" ? [...eligible.keys()] : keys.filter((key) => eligible.has(key));
      if (names.length > 0 && objects.some(mayBeGlobalObject)) for (const name of names) spelled.add(name);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return spelled;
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
 * (#8781) The names a program that makes realms may read off another realm's global object, an object it cannot tell from
 * any other: every member name read off something else than its own global object (`$262.createRealm().global.Map`), and
 * where it reads a member by a name it composes (`other[TA.name]`), every name the program spells.
 */
export function namesOfOtherRealms(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  if (!makesRealms(sourceFiles)) return names;
  const composes = sourceFiles.some(readsComposedName);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && HELD_GLOBALS.has(node.text) && (composes || isMemberOfAnotherObject(node)))
      names.add(node.text);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return names;
}
