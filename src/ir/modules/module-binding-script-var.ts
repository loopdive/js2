// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The source facts a write-certified SCRIPT `var` home rests on, shared by
 * every certifier of one (#7252's class instance, #7292's string vec, #7274's
 * native buffers, #7354's IR-owned typed home): where the binding is written,
 * and whether a use reads a slot that has been written. (#7685) The typed
 * home's facts hold for an ES module's top-level `var` as for a script's.
 *
 * (#7354 H2) On the Prepared path a script binding (a top-level `var` or function declaration) is written only by
 * the identifier writes, (#7372 2a-3) the Annex B block-function evaluations of its name (§B.3.2.2,
 * `annexBWritesScriptBinding`) and (#8300) the initialized `var`s of a function's name (`functionVarStores`) that
 * {@link preparedBindingRewritten} sees. The binding is a property of the global
 * object (§9.1.1.4, §16.1.7), so other routes reach it too, and on this path each refuses or aborts at its own site:
 *   - the global object as a value: script or sloppy-function `this`, `globalThis`, `Object.defineProperty(this, …)`;
 *   - dynamic code: `eval`, `Function`, `x.constructor(…)`;
 *   - `with`: the checker resolves no symbol for a name in its body, so a write there is invisible to the query;
 *   - `delete`;
 *   - a parameter initializer (`function w(a = (f = v)) { var f; }`): the checker resolves `f` to the body's `var`,
 *     but the write hits the outer binding (§10.2.11).
 * A slice that admits one of these routes writes the binding's home or refuses;
 * tests/issue-7354-h2-script-binding-routes.test.ts holds a program for each. The ordinary pipeline has no such
 * invariant (a host `eval` runs there), so {@link scriptVarWrites}, which its certifiers share, still declines under
 * `with` / direct `eval`.
 */
import type { ModuleExports } from "./module-export-resolution.js";
import { isDescendantOf } from "../../shared/identifier-positions.js";
import { ts } from "../../ts-api.js";
import {
  hasDynamicScope,
  identifierValueSymbol,
  outermostParenthesized,
  type IdentifierWrite,
} from "../../shared/binding-writes.js";
import { storesBinding } from "../bindings/const-binding-writes.js";
import { bindingWrites } from "../../shared/binding-write-index.js";
import {
  isValueReference,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../../shared/intrinsic-prototype-writes.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { mayReachScriptBinding, ownSources } from "../realm-library/program-parts.js";
import { functionVarStores, isRedeclaredScriptFunction, sharesFunctionBinding } from "./script-function-bindings.js";
import {
  isResourceDeclarationList,
  isTopLevelStatementDeclaration,
  isTopLevelVarList,
  isVarDeclarationList,
} from "../../shared/var-declaration-lists.js";

/**
 * Every write of the script var `declaration` anywhere in its source (its own initializer included), or `undefined`
 * when its name is a pattern, has no checker symbol, or a `with` / direct `eval` could write it outside checker
 * identity.
 */
export function scriptVarWrites(
  checker: ts.TypeChecker,
  declaration: ts.VariableDeclaration,
): readonly IdentifierWrite[] | undefined {
  const { name } = declaration;
  if (!ts.isIdentifier(name) || hasDynamicScope(declaration.getSourceFile())) return undefined;
  return identifierWrites(checker, name);
}

/**
 * (#7687) The identifier writes into the binding `name` declares other than its own declaration, on the Prepared
 * path (module doc), or `undefined` when they are unknown ({@link identifierWrites}). Unlike {@link scriptVarWrites}
 * it does not decline under `with` / direct `eval`: on this path those refuse at their own site.
 */
export function preparedOtherWrites(
  checker: ts.TypeChecker,
  name: ts.Identifier,
): readonly IdentifierWrite[] | undefined {
  return identifierWrites(checker, name)?.filter((write) => write.target !== name);
}

/**
 * (#7354 H2) Whether anything but its own declaration stores into the binding `name` declares (a `var`'s or a
 * function declaration's name), on the Prepared path (module doc): an identifier write, or another declaration
 * ({@link declarationsStoreInto}). (#8466) A write to an immutable binding, a `const` or a class's name inside its
 * body, throws and stores nothing.
 */
export function preparedBindingRewritten(checker: ts.TypeChecker, name: ts.Identifier): boolean {
  const writes = preparedOtherWrites(checker, name);
  return writes === undefined || writes.some(({ target }) => storesBinding(target)) || declarationsStoreInto(name);
}

/**
 * Whether another declaration stores into the script binding `name` declares, which no identifier write shows.
 * (#7372 2a-3) An Annex B block function of the script writes a script binding of its name when it is evaluated;
 * (#8300) so does an initialized `var` of a function's name, whose declarator the checker gives a symbol of its own.
 */
export function declarationsStoreInto(name: ts.Identifier): boolean {
  return (
    (isScriptBindingName(name) && annexBWritesScriptBinding(name.getSourceFile(), name.text)) ||
    (ts.isFunctionDeclaration(name.parent) && functionVarStores(name.parent).length > 0)
  );
}

/**
 * Whether a call of `declaration` by name reads its binding instead of calling its body directly: (#7354 H2) the
 * binding is rewritten, which may leave any value in it, or (#8300) a Script's other declaration of the name shares
 * it, which leaves the last declaration's function in it where the checker types the call by the first's.
 */
export function callReadsBinding(checker: ts.TypeChecker, declaration: ts.FunctionDeclaration): boolean {
  return (
    (declaration.name !== undefined && preparedBindingRewritten(checker, declaration.name)) ||
    isRedeclaredScriptFunction(declaration)
  );
}

/** A script-level binding's name: a `var`'s (at any depth outside functions) or a top-level function's. */
function isScriptBindingName(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isFunctionDeclaration(parent)) return ts.isSourceFile(parent.parent);
  return ts.isVariableDeclaration(parent) && ts.findAncestor(parent, ts.isFunctionLike) === undefined;
}

/**
 * The identifier writes of the binding `name` declares, in its own file (`binding-write-index.ts`), or `undefined`
 * when the checker binds no symbol to the name (inside `with`): its writes are then unknown.
 */
function identifierWrites(checker: ts.TypeChecker, name: ts.Identifier): readonly IdentifierWrite[] | undefined {
  const binding = checker.getSymbolAtLocation(name);
  return binding && bindingWrites(checker, [name.getSourceFile()], binding);
}

/**
 * True when `node` is the declaration itself or a module-init use that runs
 * after it, so the script var's slot has been written: a top-level statement
 * after it, outside every function and class body. Which operators a home
 * lets read the slot is the home's own rule: the class-instance, capability,
 * vec and native-buffer homes refuse a `typeof` / `delete` operand
 * (`isTypeofOrDeleteOperand`); the string home (#7346) reads `typeof`'s.
 */
export function scriptVarUseFollowsDeclaration(
  node: ts.Identifier,
  declaration: ts.VariableDeclaration | ts.BindingElement,
): boolean {
  if (node === declaration.name) return true;
  const statement = ts.findAncestor(declaration, ts.isVariableStatement);
  return statement !== undefined && placedAfter(node, statement.end, isCallable);
}

/**
 * `node` sits after `statementEnd` and no enclosing node `defers` may run it from earlier code. A certified home
 * defers every function and class (`isCallable`); the typed home only a hoisted function (`isHoistedFunction`),
 * since any other one is created where it stands.
 */
function placedAfter(node: ts.Node, statementEnd: number, defers: (enclosing: ts.Node) => boolean): boolean {
  return node.pos >= statementEnd && ts.findAncestor(node.parent, defers) === undefined;
}

function isCallable(node: ts.Node): boolean {
  return ts.isFunctionLike(node) || ts.isClassLike(node);
}

/** A `var` declarator binding one name, the only shape a script var's typed home can be. */
export type NamedVariableDeclaration = ts.VariableDeclaration & { readonly name: ts.Identifier };

/**
 * (#7354 V) True when no read of the top-level `var` `declaration` can run before its initializer: a typed slot has
 * no `undefined`, so a read of the hoisted binding would answer the slot's zero. The declaration is a top-level
 * statement's or (#7372) a top-level `for (;;)` head's, initialized, and every read either is placed after its
 * list outside every hoisted function, or sits in a hoisted function nothing before the list can call
 * (`callableBefore`). Name-based, like
 * `isAlwaysUndefinedVar`: every reference spelled with the name is a read unless the checker binds it to another
 * symbol, a plain `=` target only writes, and code the walk cannot see (`eval`, `Function`) declines. Only the
 * declaration's own file is walked: the caller answers for the program's other scripts, which share its global.
 */
export function scriptVarReadsFollowInitializer(
  checker: ts.TypeChecker,
  declaration: NamedVariableDeclaration,
): boolean {
  const { name, initializer } = declaration;
  if (!initializer || !runsBeforeLaterTopLevelCode(declaration)) return false;
  const sourceFile = declaration.getSourceFile();
  if (sourceRunsDynamicCode(sourceFile)) return false;
  const statementEnd = declaration.parent.end;
  const binding = checker.getSymbolAtLocation(name);
  const isRead = (node: ts.Identifier): boolean => {
    if (!isValueReference(node)) return false;
    const user = outermostParenthesized(node);
    if (ts.isBinaryExpression(user.parent) && user.parent.left === user && isPlainAssignment(user.parent)) return false;
    const symbol = identifierValueSymbol(checker, node);
    // An unresolved name (inside `with`, the checker binds none) may be this binding.
    return symbol === binding || symbol === undefined;
  };
  const callable = new Map<ts.FunctionDeclaration, boolean>();
  return spellingsOf(sourceFile, name.text).every((node) => {
    if (!ts.isIdentifier(node) || !isRead(node)) return true;
    const fn = ts.findAncestor(node.parent, isHoistedFunction);
    return fn ? !callableBefore(fn, statementEnd, callable) : node.pos >= statementEnd;
  });
}

/**
 * Which top-level variables every read finds with the value of the initializer (#8886): those of a module that exports
 * them nowhere here, or (#10730) of the program's only script where nothing reaches them through the global object. The
 * file has no code that finds names at run time. A `let` or `const` read too early throws; a `var` must not be read
 * then, nor be declared again. The functions of a module that imports itself have other names there. On a longer cycle of
 * imports another module may read it too early, which only `moduleExports` knows. Writes are the caller's question.
 */
export function initializedVariables(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  moduleExports?: Pick<ModuleExports, "mayBeReadEarly">,
): (declaration: ts.VariableDeclaration) => boolean {
  // A function in a block stores without a write of an identifier. A `var` of a function's name has no storage of its own.
  const isPrivateInScript = (declaration: NamedVariableDeclaration, { text }: ts.Identifier): boolean =>
    ownSources(sources).length === 1 &&
    !mayReachScriptBinding(sources, text) &&
    !annexBWritesScriptBinding(declaration.getSourceFile(), text) &&
    !sharesFunctionBinding(declaration);
  return (declaration) => {
    const { name, parent: list } = declaration;
    const file = declaration.getSourceFile();
    if (
      !ts.isIdentifier(name) ||
      !isTopLevelStatementDeclaration(declaration) ||
      !ts.isVariableDeclarationList(list) ||
      isResourceDeclarationList(list) ||
      (list.parent as ts.VariableStatement).modifiers?.length ||
      hasDynamicScope(file) ||
      !(ts.isExternalModule(file) || isPrivateInScript(declaration as NamedVariableDeclaration, name))
    )
      return false;
    if (!isVarDeclarationList(list)) return true;
    return (
      checker.getSymbolAtLocation(name)?.declarations?.length === 1 &&
      !importsItself(file, checker) &&
      !moduleExports?.mayBeReadEarly(declaration) &&
      scriptVarReadsFollowInitializer(checker, declaration as NamedVariableDeclaration)
    );
  };
}

function importsItself(file: ts.SourceFile, checker: ts.TypeChecker): boolean {
  const own = checker.getSymbolAtLocation(file);
  return file.statements.some(
    (statement) => ts.isImportDeclaration(statement) && checker.getSymbolAtLocation(statement.moduleSpecifier) === own,
  );
}

/**
 * (#7372) Whether the declarator's list is a top-level statement's or a top-level `for (;;)` head's: either runs
 * once, before every later top-level statement and, for a head, before the loop's test, body and update.
 */
function runsBeforeLaterTopLevelCode(declaration: ts.VariableDeclaration): boolean {
  if (isTopLevelStatementDeclaration(declaration)) return true;
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) && ts.isForStatement(list.parent) && isTopLevelVarList(list);
}

/**
 * Whether code before `statementEnd` may call the hoisted function `fn`: the global object escapes (a computed
 * member of it may be `fn`), or its name is spelled (a reference, a member name, a string) outside `fn` anywhere
 * but where `placedAfter` the statement. (#7685) In an ES module a spelling inside another hoisted function that is
 * itself not callable before the statement runs no earlier than that function does. The step is as sound for a
 * script, where it retypes script `var`s: that is its own change (#7712).
 *
 * `callable` holds this query's answers for the one statement, so a helper graph is walked once per function and not
 * once per call path. A function is entered as callable while it is being answered, which makes a cycle callable; an
 * answer that read such an entry is only ever more callable than the truth.
 */
function callableBefore(
  fn: ts.FunctionDeclaration,
  statementEnd: number,
  callable: Map<ts.FunctionDeclaration, boolean>,
): boolean {
  const known = callable.get(fn);
  if (known !== undefined) return known;
  callable.set(fn, true);
  const sourceFile = fn.getSourceFile();
  // Nameless only as a module's `export default function () {}`, which an importer in a cycle runs first.
  const answer =
    fn.name === undefined ||
    sourceMayWriteGlobalObject(sourceFile) ||
    spellingsOf(sourceFile, fn.name.text).some((node) => {
      if (isDescendantOf(node, fn) || placedAfter(node, statementEnd, isHoistedFunction)) return false;
      const caller = ts.isExternalModule(sourceFile) ? ts.findAncestor(node.parent, isHoistedFunction) : undefined;
      return caller === undefined || callableBefore(caller, statementEnd, callable);
    });
  callable.set(fn, answer);
  return answer;
}

const spellingIndexCache = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Node[]>>();

/** Every identifier and string literal of `sourceFile` spelled `text`, in source order; the file is indexed once. */
function spellingsOf(sourceFile: ts.SourceFile, text: string): readonly ts.Node[] {
  let index = spellingIndexCache.get(sourceFile);
  if (index === undefined) {
    const built = new Map<string, ts.Node[]>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
        const found = built.get(node.text);
        if (found) found.push(node);
        else built.set(node.text, [node]);
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sourceFile, visit);
    spellingIndexCache.set(sourceFile, (index = built));
  }
  return index.get(text) ?? [];
}

/**
 * A function declaration that is a top-level statement, labelled or not: its function exists before the first
 * statement runs. A nested one is created where its enclosing code runs.
 */
function isHoistedFunction(node: ts.Node): node is ts.FunctionDeclaration {
  if (!ts.isFunctionDeclaration(node)) return false;
  let statement: ts.Node = node;
  while (ts.isLabeledStatement(statement.parent)) statement = statement.parent;
  return ts.isSourceFile(statement.parent);
}

function isPlainAssignment(expression: ts.BinaryExpression): boolean {
  return expression.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

/** True when `node` is the operand of `typeof` / `delete`. */
export function isTypeofOrDeleteOperand(node: ts.Identifier): boolean {
  const parent = outermostParenthesized(node).parent;
  return ts.isTypeOfExpression(parent) || ts.isDeleteExpression(parent);
}

/** A declaration that binds a single literal without looking anything up or running user code. */
export function literalBindingType({ name, initializer }: ts.VariableDeclaration): "number" | "boolean" | undefined {
  if (!ts.isIdentifier(name) || !initializer) return undefined;
  if (ts.isNumericLiteral(initializer)) return "number";
  if (initializer.kind === ts.SyntaxKind.TrueKeyword || initializer.kind === ts.SyntaxKind.FalseKeyword)
    return "boolean";
  return undefined;
}
