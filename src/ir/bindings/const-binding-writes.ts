// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7014) Writes to an immutable binding: a `const`, an import (§9.1.1.5.5
 * CreateImportBinding), a class's name inside its body, a named function
 * expression's own name, or (#8660) a constant property of the global object
 * (`NaN`, `Infinity`, `undefined`).
 *
 * Such a write is a TypeScript error that still emits code. The selector refuses
 * a subject that holds one (`firstConstBindingWrite`), and (#7106) a
 * destructuring declaration whose leaf is written at all
 * (`declarationBindingWritten`). (#8466) The Prepared path has no selector:
 * from-ast lowers the write through `immutableReference`
 * (`lowering/immutable-binding.ts`).
 */
import { ts, forEachChild } from "../../ts-api.js";
import { GLOBAL_CONSTANTS, isUndeclaredInFile } from "../../shared/ambient-intrinsics.js";
import { isLexicalBindingWrite, varDeclaratorWrittenNames } from "../../shared/binding-writes.js";
import { isDescendantOf } from "../../shared/identifier-positions.js";
import { isConstantDeclarationList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { collectPatternBindingNames, functionBodyBinds, importedNames } from "../analysis/ast-scope.js";
import { isFunctionScopeBoundary, opensVarScope } from "../../shared/var-scopes.js";

/**
 * The first identifier in `root` that writes a `const` binding: any assignment,
 * `++`/`--`, destructuring or loop-head target, nested functions included. The
 * selector refuses such a subject whole (`constBindingWriteRefused`).
 */
export function firstConstBindingWrite(root: ts.Node): ts.Identifier | undefined {
  let write: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (write) return;
    if (ts.isIdentifier(node) && writesImmutableBinding(node)) write = node;
    else forEachChild(node, visit);
  };
  visit(root);
  return write;
}

/** Whether `id` is a write that stores nothing: one to an immutable binding, which throws or does nothing. */
export const writesImmutableBinding = (id: ts.Identifier): boolean =>
  isLexicalBindingWrite(id) && immutableBindingOf(id) !== undefined;

/** (#8466) Whether `id` is a write that stores: one to an immutable binding throws, or does nothing. */
export function storesBinding(id: ts.Identifier): boolean {
  return isLexicalBindingWrite(id) && immutableBindingOf(id) === undefined;
}

type ImmutableBinding = "const" | "import" | "function name" | "global constant";
/** What declares a name in a block-level scope. */
type BlockBinding = "mutable" | "const" | "import";

/**
 * (#7014) The kind of immutable binding the write target `id` resolves to, or
 * `undefined` for a mutable binding or none. Syntactic:
 * the nearest enclosing declaration of the name wins — a block's (a whole
 * `switch` body's) `let`/`const` (pattern leaves included), function or
 * class; a loop head's `let`/`const`; a catch parameter; a function's own locals (parameters,
 * hoisted `var`s, a sloppy block function's `var` of B.3.2.1; its parameter
 * list sees the parameters alone). A class's name inside its body is a strict immutable binding
 * (§15.7.14 step 3.a), as a `const` is; a function expression's own name is not
 * strict (§15.2.5), so only strict code's write to it throws. (#8660) A name of
 * `GLOBAL_CONSTANTS` that reaches the script's scope is the global object's: a
 * Script's `var` of that name declares nothing new (§9.1.1.4.17).
 */
export function immutableBindingOf(id: ts.Identifier): ImmutableBinding | undefined {
  const binds = (name: ts.BindingName): boolean => [...collectPatternBindingNames(name)].includes(id.text);
  const declares = (list: ts.VariableDeclarationList): boolean => list.declarations.some((d) => binds(d.name));
  for (let child: ts.Node = id, n = child.parent; n; child = n, n = child.parent) {
    if (ts.isSourceFile(n) && isGlobalConstantIn(n, id)) return "global constant";
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n)) {
      const declared = blockDeclarations(n).get(id.text);
      if (declared !== undefined) return declared === "mutable" ? undefined : declared;
    }
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isForStatement(n)) && n.initializer) {
      const init = n.initializer;
      if (ts.isVariableDeclarationList(init) && !isVarDeclarationList(init) && declares(init)) {
        return isConstantDeclarationList(init) ? "const" : undefined;
      }
    }
    if (ts.isCatchClause(n) && n.variableDeclaration && binds(n.variableDeclaration.name)) return undefined;
    if (functionBodyBinds(n, child, id.text)) return undefined;
    if (ts.isParameter(child) && (n as ts.SignatureDeclaration).parameters.some((p) => binds(p.name))) return undefined;
    if (ts.isFunctionExpression(n) && n.name?.text === id.text) return "function name";
    if (ts.isClassLike(n) && n.name?.text === id.text) return "const";
  }
  return undefined;
}

/** Whether `id`, which no inner scope of `source` declares, names a constant of the global object. */
function isGlobalConstantIn(source: ts.SourceFile, id: ts.Identifier): boolean {
  if (!GLOBAL_CONSTANTS.has(id.text)) return false;
  return !ts.isExternalModule(source) || isUndeclaredInFile(id) || keepsUndefined(source, id.text);
}

/**
 * Whether `name` is `undefined` and any `var undefined;` of the module `source` keeps the global's value, since nothing
 * writes it (by name, as below): libraries declare it so that no script can change it for them.
 */
function keepsUndefined(source: ts.SourceFile, name: string): boolean {
  if (name !== "undefined" || blockDeclarations(source).has(name)) return false;
  const { targets, declarations } = scopeWrites(source);
  return !targets.has(name) && !declarations.get(name)?.some((use) => use.writes);
}

/**
 * (#7106) Is a name `declaration` binds written anywhere in its scope — an
 * assignment, update, destructuring or for-in/of target, or a later `var`
 * re-declaration, nested functions included? The scope is the enclosing block,
 * `switch` case block or `for` statement of a `let`/`const`, the function or
 * script of a `var`. Syntactic, so a write to a same-named inner binding counts
 * too.
 */
export function declarationBindingWritten(declaration: ts.VariableDeclaration): boolean {
  const writes = scopeWrites(bindingScopeOf(declaration));
  return [...collectPatternBindingNames(declaration.name)].some(
    (name) =>
      writes.targets.has(name) ||
      writes.declarations.get(name)?.some((other) => other.writes && other.declaration !== declaration),
  );
}

/**
 * Is the top-level `let` or `const` `declaration` written in a function declaration beside it? Such a function is a unit
 * of its own: the module's initialization, which holds the variable, does not show the write. By name, as above.
 */
export function writtenInTopLevelFunction(declaration: ts.VariableDeclaration): boolean {
  const { parent: file } = declaration.parent.parent;
  if (!ts.isIdentifier(declaration.name) || !file || !ts.isSourceFile(file)) return false;
  const { text } = declaration.name;
  return file.statements.some(
    (statement) => ts.isFunctionDeclaration(statement) && scopeWrites(statement).targets.has(text),
  );
}

function bindingScopeOf(declaration: ts.VariableDeclaration): ts.Node {
  const list = declaration.parent;
  if (list.flags & ts.NodeFlags.BlockScoped) {
    return ts.isVariableStatement(list.parent) ? blockScopeOf(list.parent.parent) : list.parent;
  }
  let scope: ts.Node = list;
  while (scope.parent && !isFunctionScopeBoundary(scope)) scope = scope.parent;
  return scope;
}

/** The scope of a block-level declaration in `statements`: a `case` clause's is its whole `switch` body. */
function blockScopeOf(statements: ts.Node): ts.Node {
  return ts.isCaseClause(statements) || ts.isDefaultClause(statements) ? statements.parent : statements;
}

/**
 * What one scope declares and writes, each table built the first time it is
 * asked for, so a query looks a name up instead of rescanning the scope. Keyed
 * by the scope node in a `WeakMap`: parsed nodes are immutable for a compile
 * and the entries go with the AST, as `ownLocalsCache` (`binding-info.ts`)
 * holds own-locals.
 */
interface ScopeTables {
  declared?: ReadonlyMap<string, BlockBinding>;
  writes?: ScopeWrites;
}

/** A declaration of a variable, and whether it writes it: a `var` with an initializer. */
interface VariableUse {
  readonly declaration: ts.VariableDeclaration;
  readonly writes: boolean;
}

/** The writes in a scope by name, nested functions included, each list in source order. */
interface ScopeWrites {
  readonly targets: ReadonlyMap<string, readonly ts.Identifier[]>;
  readonly declarations: ReadonlyMap<string, readonly VariableUse[]>;
}

const tablesByScope = new WeakMap<ts.Node, ScopeTables>();

function tablesOf(scope: ts.Node): ScopeTables {
  let tables = tablesByScope.get(scope);
  if (!tables) tablesByScope.set(scope, (tables = {}));
  return tables;
}

/**
 * Each name the block-level scope of `statements` declares, mapped to what its
 * first declaration there is: a `let`/`const` (pattern leaves included), a
 * function or class, which is mutable, or an import. A `var` is its function's
 * or script's.
 */
function blockDeclarations(
  statements: ts.Block | ts.SourceFile | ts.ModuleBlock | ts.CaseOrDefaultClause,
): ReadonlyMap<string, BlockBinding> {
  const scope = blockScopeOf(statements);
  return (tablesOf(scope).declared ??= collectBlockDeclarations(
    ts.isCaseBlock(scope) ? scope.clauses.flatMap((clause) => clause.statements) : statements.statements,
  ));
}

function collectBlockDeclarations(statements: readonly ts.Statement[]): ReadonlyMap<string, BlockBinding> {
  const table = new Map<string, BlockBinding>();
  const declare = (name: string, binding: BlockBinding): void => {
    if (!table.has(name)) table.set(name, binding);
  };
  for (const st of statements) {
    if (ts.isVariableStatement(st)) {
      if (isVarDeclarationList(st.declarationList)) continue;
      const binding = isConstantDeclarationList(st.declarationList) ? "const" : "mutable";
      for (const d of st.declarationList.declarations) {
        for (const name of collectPatternBindingNames(d.name)) declare(name, binding);
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      declare(st.name.text, "mutable");
    } else if (ts.isImportDeclaration(st)) {
      for (const name of importedNames(st)) declare(name, "import");
    }
  }
  return table;
}

function scopeWrites(scope: ts.Node): ScopeWrites {
  return (tablesOf(scope).writes ??= collectScopeWrites(scope));
}

function append<T>(lists: Map<string, T[]>, name: string, item: T): void {
  const list = lists.get(name);
  if (list) list.push(item);
  else lists.set(name, [item]);
}

function collectScopeWrites(scope: ts.Node): ScopeWrites {
  const targets = new Map<string, ts.Identifier[]>();
  const declarations = new Map<string, VariableUse[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isLexicalBindingWrite(node)) append(targets, node.text, node);
    if (ts.isVariableDeclaration(node)) {
      const written = new Set(varDeclaratorWrittenNames(node).map((id) => id.text));
      for (const name of new Set(collectPatternBindingNames(node.name)))
        append(declarations, name, { declaration: node, writes: written.has(name) });
    }
    forEachChild(node, visit);
  };
  visit(scope);
  return { targets, declarations };
}

/**
 * (#9260) Whether `code`, a function or its body, writes `name` outside of `inner`: a store that `counts`, or (#6992) a
 * `var` of its own with an initializer for a name that `code` has declared before, as its `parameters` are.
 */
export function writtenOutside(
  inner: ts.Node,
  name: string,
  code: ts.Node,
  parameters: ReadonlySet<string>,
  counts: (store: ts.Identifier) => boolean,
): boolean {
  const { targets, declarations } = scopeWrites(code);
  const outside = (node: ts.Node): boolean => !isDescendantOf(node, inner);
  if (targets.get(name)?.some((store) => outside(store) && storesBinding(store) && counts(store))) return true;
  // (#9687) The `var` of an inner function is that function's.
  const own = (node: ts.Node): boolean =>
    ts.findAncestor(node, (around) => around === code || opensVarScope(around)) === code;
  const declared = declarations.get(name)?.filter(({ declaration }) => own(declaration) && outside(declaration)) ?? [];
  return declared.slice(parameters.has(name) ? 0 : 1).some((use) => use.writes);
}
