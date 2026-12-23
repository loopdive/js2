// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8654) What the source shows of the callees a Prepared program constructs (`source-held-constructors.ts`).
import { ts } from "../../ts-api.js";
import {
  hasDynamicScope,
  isBindingSiteName,
  isNonReferenceName,
  isPlainAssignmentTarget,
  isStoreTarget,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import {
  sourceMayWriteUnspelledMember,
  sourceRunsDynamicCode,
  sourceSpellsName,
} from "../../shared/intrinsic-prototype-writes.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { bindingOf, isFunctionScopeBoundary, namesakesOf } from "../analysis/ast-scope.js";
import { VALUE_CONSTRUCTORS, type RealmConstructor, type RealmObject } from "../program/builtin-prototype-keys.js";

/** What an identifier reads of the realm: a constructor or a plain object, and the member read off it. */
export interface RealmRead {
  readonly ctor?: RealmConstructor;
  readonly object?: RealmObject;
  readonly member?: string;
}
export type RealmReader = (node: ts.Identifier) => RealmRead | undefined;

/** The name a declaration or an assignment gives the value read at `node` (`var E = Error`). */
export function aliasOf({ parent }: ts.Identifier): string | undefined {
  const target = ts.isVariableDeclaration(parent)
    ? parent.name
    : ts.isBinaryExpression(parent) && isPlainAssignmentTarget(parent.left)
      ? parent.left
      : undefined;
  return target && ts.isIdentifier(target) ? target.text : undefined;
}

const isSourceFunction = (value: ts.Node): boolean =>
  ts.isFunctionExpression(value) ||
  ts.isFunctionDeclaration(value) ||
  ts.isArrowFunction(value) ||
  ts.isClassLike(value);

/** Whether `value` is spelled as something no realm constructor is: a source function or a literal. */
const isNoRealmConstructor = (value: ts.Node): boolean =>
  isSourceFunction(value) ||
  ts.isLiteralExpression(value) ||
  ts.isObjectLiteralExpression(value) ||
  ts.isArrayLiteralExpression(value) ||
  value.kind === ts.SyntaxKind.NullKeyword ||
  value.kind === ts.SyntaxKind.TrueKeyword ||
  value.kind === ts.SyntaxKind.FalseKeyword;

/** What `node` binds or assigns a value to: that value, or `node` itself for a value the source does not spell there. */
function storedValue(node: ts.Identifier): ts.Node | undefined {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && parent.name === node) {
    const isLoopOrCatch = ts.isCatchClause(parent.parent) || !ts.isVariableStatement(parent.parent.parent);
    return parent.initializer ?? (isLoopOrCatch ? node : undefined);
  }
  if (isBindingSiteName(node)) return parent;
  if (isPlainAssignmentTarget(node)) return (outermostParenthesized(node).parent as ts.BinaryExpression).right;
  return !isNonReferenceName(node) && occurrenceIsWriteTarget(node) ? node : undefined;
}

/**
 * The names the program gives a value, by whether the source spells every one: something that is no realm constructor,
 * or a constructor by its name ({@link aliasOf}). Scopes are not told apart.
 */
function spelledNames(realmRead: RealmReader) {
  const spelled = new Set<string>();
  const others = new Set<string>();
  const isSpelled = (value: ts.Node): boolean =>
    ts.isIdentifier(value)
      ? aliasOf(value) !== undefined && realmRead(value)?.ctor !== undefined
      : isNoRealmConstructor(skipOuterExpressions(value as ts.Expression));
  return {
    note(node: ts.Identifier) {
      const value = storedValue(node);
      if (value !== undefined) (isSpelled(value) ? spelled : others).add(node.text);
    },
    has: (name: string): boolean => spelled.has(name) && !others.has(name),
  };
}

/** The members the realm itself, or a module's default export, may supply a constructor by. */
const CONSTRUCTOR_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "default",
  ...VALUE_CONSTRUCTORS.map(({ name }) => name),
]);

/** The members `new x.m()` constructs through, and whether one may hold a realm constructor. */
function constructedMembers(sourceFiles: readonly ts.SourceFile[]) {
  const constructed = new Set<string>();
  const written = new Set<string>();
  const mayHoldConstructor = (name: string): boolean =>
    CONSTRUCTOR_MEMBERS.has(name) || written.has(name) || sourceFiles.some((file) => sourceSpellsName(file, name));
  return {
    add: (name: string) => constructed.add(name),
    /** A store of `x.m = …` but of what the source spells as no realm constructor. */
    note(node: ts.PropertyAccessExpression) {
      if (!isStoreTarget(node)) return;
      const isKnown =
        isPlainAssignmentTarget(node) &&
        isNoRealmConstructor(skipOuterExpressions((outermostParenthesized(node).parent as ts.BinaryExpression).right));
      if (!isKnown) written.add(node.name.text);
    },
    mayHoldConstructor: (): boolean =>
      constructed.size > 0 &&
      ([...constructed].some(mayHoldConstructor) ||
        sourceFiles.some((file) => sourceMayWriteUnspelledMember(file) || sourceRunsDynamicCode(file))),
  };
}

/** The function whose body runs `node`, or the class whose definition does: its elements run in functions of their own. */
const codeOwner = (node: ts.Node): ts.Node | undefined =>
  ts.findAncestor(node, (at) => isFunctionScopeBoundary(at) || ts.isClassLike(at));

/** Whether the local `callee` names holds at `callee` what its `declaration` stores, without a cell or a slot. */
function holdsItsInitializer(callee: ts.Identifier, declaration: ts.VariableDeclaration): boolean {
  const owner = codeOwner(declaration);
  if (isInWithBody(callee) || codeOwner(callee) !== owner) return false;
  if (declaration.parent.flags & ts.NodeFlags.Const) return true;
  const isOwnRead = (name: ts.Identifier): boolean =>
    codeOwner(name) === owner && !isBindingSiteName(name) && !occurrenceIsWriteTarget(name);
  return (
    owner !== undefined &&
    !hasDynamicScope(owner) &&
    namesakesOf(callee)?.every((name) => name === declaration.name || isOwnRead(name)) === true
  );
}

/**
 * Whether the lowering finds the constructor `new C(…)` calls without a value (`realmConstructorOf`): the initializer of
 * a local declared before it in a block around it. A script's or a module's own binding is a global.
 */
function holdsLocalConstructor(callee: ts.Identifier, realmRead: RealmReader): boolean {
  const declaration = bindingOf(callee);
  if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
  const { initializer } = declaration;
  const statement = declaration.parent.parent;
  return (
    initializer !== undefined &&
    ts.isIdentifier(initializer) &&
    realmRead(initializer)?.ctor !== undefined &&
    ts.isVariableStatement(statement) &&
    !ts.isSourceFile(statement.parent) &&
    declaration.end < callee.pos &&
    ts.findAncestor(callee, (node) => node === statement.parent) !== undefined &&
    holdsItsInitializer(callee, declaration)
  );
}

/**
 * The callees the program constructs: by a name of its own, or by a value the source does not spell. A realm
 * constructor's name, a source function, a literal and a local that holds one ({@link holdsLocalConstructor}) are neither.
 */
export function constructedCallees(sourceFiles: readonly ts.SourceFile[], realmRead: RealmReader) {
  const constructed = new Set<string>();
  const names = spelledNames(realmRead);
  const members = constructedMembers(sourceFiles);
  let unknown = false;
  const add = (target: ts.Expression) => {
    const callee = skipOuterExpressions(target);
    if (ts.isPropertyAccessExpression(callee)) members.add(callee.name.text);
    else if (!ts.isIdentifier(callee)) unknown ||= !isNoRealmConstructor(callee);
    else if (realmRead(callee)?.ctor !== undefined) return;
    else if (isInWithBody(callee)) unknown = true;
    else constructed.add(callee.text);
  };
  const addNew = (target: ts.Expression) => {
    const callee = skipOuterExpressions(target);
    if (!ts.isIdentifier(callee) || !holdsLocalConstructor(callee, realmRead)) add(callee);
  };
  return {
    /** The names constructed; `Reflect.construct` adds its target. */
    constructed,
    add,
    addUnknown: () => void (unknown = true),
    note(node: ts.Node) {
      if (ts.isNewExpression(node)) addNew(node.expression);
      else if (ts.isPropertyAccessExpression(node)) members.note(node);
      else if (ts.isIdentifier(node)) names.note(node);
    },
    /** After the walk: whether one may be any constructor the source reads as a value. */
    mayBeAny: (): boolean =>
      unknown || members.mayHoldConstructor() || [...constructed].some((name) => !names.has(name)),
  };
}
