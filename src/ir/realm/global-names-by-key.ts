// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, or as a member of a script's `this`
 * (`this.Map`) or (#9132) of a name the program gives the object (`root.Map`), or (#10040) of a member named `globalThis`. A member read of `globalThis` stores
 * none: (#9345) it is the built-in unless a source writes the key (`unchangedGlobalMember`). Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores these on its global object, (#8762) and the built-ins the program writes, but (#8897) not a name the
 * Script declares: its property is the declaration's. For any other name the set decides coverage, not correctness: a
 * name it misses (one a method's parameter takes the object for, one composed of parts) is not stored, so an access of
 * it still stops at the object's named row (`unmodelled:%GlobalObject%`, which names the object, not the key). Which
 * names the program writes or declares, and which a bare reference reads from the object, is
 * `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for a Script's own functions.
 *
 * (#8781) The other realms of a program that makes some are copies of its own, so its realm also stores the names
 * another realm's global object may be asked for ({@link namesOfOtherRealms}).
 */
import { importedNames } from "../analysis/ast-scope.js";
import {
  importedSymbol,
  isPlainAssignmentTarget,
  namedValue,
  outermostParenthesized,
  skipOuterExpressions,
  storedValue,
} from "../../shared/binding-writes.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { answeringOperands } from "../analysis/carrier-expression.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { HELD_GLOBALS } from "../program/builtin-prototype-keys.js";
import { makesRealms } from "./realm-entry.js";

/** Whether `key` is one of the well-known symbols, which no name of a global equals. */
function isSymbolKeyed(key: ts.Expression): boolean {
  const e = skipOuterExpressions(key);
  return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Symbol";
}

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` is a Script's top-level `this`. */
const isScriptThis = (node: ts.Expression): boolean => topLevelThis(skipOuterExpressions(node)) === "script";

/** Whether `node` spells the global object: `globalThis`, or the `this` of a Script's top level. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || isScriptThis(object);
}

/** What has an object as its value: an expression, or the part of a pattern that takes it off another one. */
type ObjectSource = ts.Expression | ts.BindingElement;

/** The keys a node spells beside `objects`, any of which may be the global object. */
interface SpelledKeys {
  readonly keys: readonly string[];
  readonly objects: readonly ObjectSource[];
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

/** (#10175) `Object.getOwnPropertyDescriptors(globalThis)` reads the value of every key the object has. */
export const describedKeys = (node: ts.Node): SpelledKeys | undefined =>
  ts.isCallExpression(node) && memberKey(node.expression)?.keys[0] === "getOwnPropertyDescriptors"
    ? { keys: EVERY_GLOBAL, objects: node.arguments }
    : undefined;
const EVERY_GLOBAL: readonly string[] = [...HELD_GLOBALS.keys()];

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

/**
 * (#9730) The keys of a member access by a key the program computes (`this[names[i]]`, `globalThis[type.name]`): any
 * name the `sources` spell, as an identifier or as a text, where `admits` takes the access.
 */
export function computedKeys(
  sources: readonly ts.SourceFile[],
  admits: (access: ts.ElementAccessExpression) => boolean = () => true,
  withheld?: string,
): (node: ts.Node) => SpelledKeys | undefined {
  let spelled: readonly string[] | undefined;
  return (node) =>
    ts.isElementAccessExpression(node) &&
    literalFieldName(node) === undefined &&
    !isSymbolKeyed(node.argumentExpression) &&
    admits(node)
      ? { keys: (spelled ??= spelledNames(sources, withheld)), objects: [node.expression] }
      : undefined;
}

/**
 * (#9730) The keys of a write that replaces a value under its own name: `this[type.name] = …`. Not `globalThis`: were it
 * replaceable, no bare use of it would prove the global object.
 */
export const keysReplacedByName = (sources: readonly ts.SourceFile[]): ReturnType<typeof computedKeys> =>
  computedKeys(sources, (access) => isKeyedByName(access) && isPlainAssignmentTarget(access), "globalThis");

function spelledNames(sources: readonly ts.SourceFile[], withheld: string | undefined): readonly string[] {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  if (withheld) names.delete(withheld);
  return [...names];
}

/**
 * (#9345) The keys of a pattern that takes an object apart: `const { Map } = globalThis`, or (#10040) a member of one:
 * `const { globalThis: { Map } } = primordials`.
 */
export function patternKeys(node: ts.Node): SpelledKeys | undefined {
  if (!(ts.isBindingElement(node) || ts.isVariableDeclaration(node)) || !ts.isObjectBindingPattern(node.name))
    return undefined;
  const object = ts.isBindingElement(node) ? node : node.initializer;
  if (!object) return undefined;
  const keys = node.name.elements.map(({ propertyName, name }) => propertyName ?? name);
  return {
    keys: keys.flatMap((key) => (ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? [key.text] : [])),
    objects: [object],
  };
}

/** Whether `node` takes a member named `globalThis` off its object: `primordials.globalThis`, `{ globalThis: g }`. */
function takesGlobalThis(node: ObjectSource): boolean {
  if (!ts.isBindingElement(node)) return memberKey(node)?.keys[0] === "globalThis";
  const { propertyName: key } = node;
  return key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "globalThis";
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

/** The function that hands out a value at `node`, and the value: it returns it, or stores it in a member. */
function handedOut(node: ts.Node): readonly [maker: ts.Node | undefined, value: ts.Expression] | undefined {
  if (ts.isArrowFunction(node)) return ts.isBlock(node.body) ? undefined : [node, node.body];
  if (ts.isReturnStatement(node)) return node.expression && [ts.findAncestor(node, opensVarScope), node.expression];
  const target = ts.isBinaryExpression(node) ? node.left : undefined;
  const isMember = target && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target));
  const stored = isMember ? storedValue(target) : undefined;
  if (!stored) return undefined;
  const maker = ts.findAncestor(node, opensVarScope);
  // A function declaration that stores an object is mostly called for something else.
  return maker && ts.isFunctionDeclaration(maker) ? undefined : [maker, stored];
}

type Bindings = Set<ts.Symbol | string>;

/** Both literal and computed key scans use the same receivers. Each supplies its own key rules. */
const receiverFacts = new WeakMap<readonly ts.SourceFile[], ReturnType<typeof globalObjectTest>>();

interface ImportedBinding {
  readonly source: ts.SourceFile;
  readonly name: string;
  readonly local: ts.Symbol;
}

/** Resolve each import once, including re-exports. Its ultimate target may only become known as a holder later. */
function importsByTarget(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]) {
  const imports = new Map<ts.Symbol, ImportedBinding[]>();
  for (const source of sourceFiles) {
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      for (const name of importedNames(statement)) {
        const local = checker.resolveName(name, statement, ts.SymbolFlags.Value, false);
        const target = importedSymbol(checker, local);
        if (!local || !target || local === target) continue;
        const readers = imports.get(target);
        const binding = { source, name, local };
        if (readers) readers.push(binding);
        else imports.set(target, [binding]);
      }
    }
  }
  return imports;
}

/**
 * (#9132) Whether an expression may be the global object: one that spells it, or a name `sourceFiles` give it
 * (`var root = freeSelf || Function("return this")()`, and from there `context = context == null ? root : …`), (#9730)
 * the parameter of a function called with it, (#9575) the call of a function declaration that returns one, (#10695) a
 * call of or with a function expression that returns one or stores it in a member (`commonjs(function (module) {
 * module.exports = globalThis; })`), or (#10040) a member named `globalThis`. That may be another object, and the names
 * beside it are stored for nothing; in a program that makes realms it may be another realm's, so there it counts for
 * none. A name is found by its binding, or by its text where the checker resolves none.
 */
function globalObjectTest(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]) {
  const hasOneRealm = !makesRealms(sourceFiles);
  const holders = new Set<ts.Symbol | string>();
  /** The functions that may answer the object. */
  const makers = new Set<ts.Symbol | string>();
  const makerExpressions = new Set<ts.Node>();
  // By scope: where a function and a `var` share a name, the checker gives the `var`'s own node another symbol.
  const bindingOf = (name: ts.Identifier): ts.Symbol | string =>
    checker.resolveName(name.text, name, ts.SymbolFlags.Value, false) ?? name.text;
  const discovered: [role: Bindings, symbol: ts.Symbol][] = [];
  const add = (role: Bindings, name: ts.Identifier) => {
    const symbol = bindingOf(name);
    if (!role.has(symbol) && typeof symbol !== "string") discovered.push([role, symbol]);
    role.add(name.text).add(symbol);
  };
  const isNamed = (names: ReadonlySet<ts.Symbol | string>, node: ts.Node): boolean =>
    ts.isIdentifier(node) && names.has(node.text) && names.has(bindingOf(node));
  const isGlobalMember = (node: ObjectSource): boolean => hasOneRealm && takesGlobalThis(node);
  const mayCallMaker = (call: ts.CallExpression): boolean =>
    isNamed(makers, skipOuterExpressions(call.expression)) ||
    [call.expression, ...call.arguments].some((part) => makerExpressions.has(skipOuterExpressions(part)));
  const mayBeGlobalObject = (value: ObjectSource): boolean =>
    ts.isBindingElement(value)
      ? isGlobalMember(value)
      : answeringOperands(value).some(
          (node) =>
            (ts.isCallExpression(node) && mayCallMaker(node)) ||
            isNamed(holders, node) ||
            spellsGlobalObject(node) ||
            callsReturnThis(node) ||
            isGlobalMember(node),
        );
  const calledFunction = (call: ts.CallExpression): ts.SignatureDeclaration | undefined => {
    const callee = skipOuterExpressions(call.expression);
    if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) return callee;
    const made = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee)?.valueDeclaration : undefined;
    return made && ts.isFunctionDeclaration(made) ? made : undefined;
  };
  const addNamed = (node: ts.Node): void => {
    const [name, value] = namedValue(node) ?? [];
    if (name && value && mayBeGlobalObject(value)) add(holders, name);
  };
  const addMaker = (node: ts.Node): void => {
    const [maker, value] = handedOut(node) ?? [];
    if (!maker || !mayBeGlobalObject(value!)) return;
    if (!ts.isFunctionDeclaration(maker)) makerExpressions.add(maker);
    else if (maker.name) add(makers, maker.name);
  };
  /** (#10926) `globalThis.global = globalThis`, which Node's library runs first: the bare name is the object everywhere. */
  const addGlobalName = (statement: ts.Statement): void => {
    const target =
      ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) && statement.expression.left;
    if (!target || !ts.isPropertyAccessExpression(target) || !ts.isIdentifier(target.name)) return;
    const value = spellsGlobalObject(target.expression) && storedValue(target);
    if (value && mayBeGlobalObject(value)) add(holders, target.name);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && isGlobalMember(node)) add(holders, node.name);
    if (ts.isCallExpression(node))
      node.arguments.forEach((argument, i) => {
        const parameter = mayBeGlobalObject(argument) && calledFunction(node)?.parameters[i]?.name;
        if (parameter && ts.isIdentifier(parameter)) add(holders, parameter);
      });
    // Code in the value may read the name, and may be what makes the value.
    addNamed(node);
    ts.forEachChild(node, visit);
    addNamed(node);
    addMaker(node);
  };
  // Discover the bindings before resolving any imports, regardless of source order.
  const sources = new Set(sourceFiles.filter((source) => /this|global|\\/.test(source.text)));
  for (const { statements } of sources) statements.forEach(addGlobalName);
  sources.forEach(visit);
  if (discovered.length) {
    const imports = importsByTarget(checker, sourceFiles);
    const readers = new Set<ts.SourceFile>();
    // A reader may export a fresh binding. Each symbol enters the worklist at most once per role.
    while (discovered.length) {
      for (const [role, symbol] of discovered) {
        const bindings = imports.get(symbol);
        if (!bindings) continue;
        for (const { name, local, source } of bindings) {
          role.add(name).add(local);
          readers.add(source);
        }
      }
      discovered.length = 0;
      for (const source of readers) {
        sources.add(source);
        visit(source);
      }
      readers.clear();
    }
  }
  return { checker, sources, mayBeGlobalObject };
}

/** The names of `eligible` that the sources spell, by `rules`, beside the global object or a name they give it. */
export function namesBesideGlobalObject(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  eligible: Pick<ReadonlySet<string>, "has">,
  ...rules: readonly ((node: ts.Node) => SpelledKeys | undefined)[]
): ReadonlySet<string> {
  let facts = receiverFacts.get(sourceFiles);
  if (facts?.checker !== checker) {
    facts = globalObjectTest(checker, sourceFiles);
    receiverFacts.set(sourceFiles, facts);
  }
  const { sources, mayBeGlobalObject } = facts;
  const spelled = new Set<string>();
  // Computed keys and script functions reuse one list at many sites. Filter it only
  // once per eligible set, but wait for an actual global receiver before taking it.
  const remaining = new WeakMap<readonly string[], readonly string[]>();
  const visit = (node: ts.Node): void => {
    for (const rule of rules) {
      const match = rule(node);
      if (!match?.keys.length || !match.objects.length) continue;
      const { keys, objects } = match;
      let names = remaining.get(keys);
      if (!names) {
        names = keys.filter((key) => eligible.has(key));
        remaining.set(keys, names);
      }
      if (names.length > 0 && objects.some(mayBeGlobalObject)) {
        for (const name of names) spelled.add(name);
        remaining.set(keys, []);
      }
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

/** Whether the key of `access` is the `name` of another value. */
const isKeyedByName = ({ argumentExpression: key }: ts.ElementAccessExpression): boolean =>
  ts.isPropertyAccessExpression(key) && key.name.text === "name";

/** Whether code below `node` reads a member by the `name` of another value. */
const readsComposedName = (node: ts.Node): boolean =>
  (ts.isElementAccessExpression(node) && isKeyedByName(node)) || ts.forEachChild(node, readsComposedName) === true;

/**
 * (#8781) The names a program that makes realms may read off another realm's global object, an object it cannot tell from
 * any other: every member name read off something else than its own global object (`$262.createRealm().global.Map`),
 * (#10058) every name in the body of a `with`, whose object may be that one (a text's code, `realm-eval-code.ts`), and
 * where it reads a member by a name it composes (`other[TA.name]`), every name the program spells.
 */
export function namesOfOtherRealms(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  if (!makesRealms(sourceFiles)) return names;
  const composes = sourceFiles.some(readsComposedName);
  const add = (name: string) => HELD_GLOBALS.has(name) && names.add(name);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && (composes || isMemberOfAnotherObject(node))) add(node.text);
    withBodyNames(node)?.keys.forEach(add);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return names;
}
