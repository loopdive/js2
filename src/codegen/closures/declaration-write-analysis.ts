// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { collectWrittenIdentifiers } from "../closures.js";
import { isAnnexBValueReference } from "../../shared/annexb-block-functions.js";

/** Names a statement writes or initializes after offset `after`. */
function collectStatementWrites(statement: ts.Statement, after: number, written: Set<string>): void {
  const collectInitializedNames = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (node.end <= after) return;
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      written.add(node.name.text);
    }
    ts.forEachChild(node, collectInitializedNames);
  };
  collectWrittenIdentifiers(statement, written);
  collectInitializedNames(statement);
}

// (#1058) Writes of a statement that lies wholly after a declaration do not
// depend on the declaration, so each is computed once. Rescanning every later
// statement for each nested function made large bodies (TypeScript's
// `createTypeChecker`: 2,000 nested functions) quadratic to compile.
const laterStatementWrites = new WeakMap<ts.Statement, ReadonlySet<string>>();

/** Captures a declaration closure must observe after it is created. */
export function collectOwnerBindingsWrittenAfterDeclaration(stmt: ts.FunctionDeclaration): Set<string> {
  let owner: ts.Node | undefined = stmt.parent;
  while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
  const ownerBody = owner && ts.isFunctionLike(owner) ? (owner as ts.FunctionLikeDeclarationBase).body : undefined;
  const body = ts.isSourceFile(owner) ? owner : ownerBody && ts.isBlock(ownerBody) ? ownerBody : undefined;
  const written = new Set<string>();
  if (!body) return written;

  for (const statement of body.statements) {
    if (statement.end <= stmt.end) continue;
    if (statement.pos < stmt.end) {
      // The statement encloses the declaration: only its later part counts.
      collectStatementWrites(statement, stmt.end, written);
      continue;
    }
    let writes = laterStatementWrites.get(statement);
    if (writes === undefined) {
      const collected = new Set<string>();
      collectStatementWrites(statement, -1, collected);
      writes = collected;
      laterStatementWrites.set(statement, writes);
    }
    for (const name of writes) written.add(name);
  }
  return written;
}

const scopeVariableDeclarationCache = new WeakMap<ts.Node, Map<string, ts.VariableDeclaration>>();

/**
 * (#1058) First `VariableDeclaration` per identifier name in `scope`, in
 * pre-order, without entering nested functions or classes. Built once per
 * scope: scanning the enclosing body again for every capture of every nested
 * function made TypeScript's `createTypeChecker` (about 380 captures, 2,000
 * nested functions) cubic to compile.
 */
export function scopeVariableDeclarations(scope: ts.Node): Map<string, ts.VariableDeclaration> {
  let names = scopeVariableDeclarationCache.get(scope);
  if (names !== undefined) return names;
  const found = new Map<string, ts.VariableDeclaration>();
  const scan = (node: ts.Node): void => {
    if (node !== scope && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !found.has(node.name.text)) {
      found.set(node.name.text, node);
    }
    ts.forEachChild(node, scan);
  };
  scan(scope);
  names = found;
  scopeVariableDeclarationCache.set(scope, names);
  return names;
}

const scopeOwnBindingCache = new WeakMap<ts.Node, Map<string, ts.VariableDeclaration | null>>();

/**
 * (#7624) The bindings `scope` itself introduces, by name: the lexical declarations of a block, a case block, a
 * `for` head or a `catch` clause; for a function or the source file, also its parameters and every `var` (not
 * entering nested functions). `null` marks a binding that is not a plain `VariableDeclaration` (a parameter, a
 * pattern element, a class or function declaration).
 */
function scopeOwnBindings(scope: ts.Node): Map<string, ts.VariableDeclaration | null> {
  const cached = scopeOwnBindingCache.get(scope);
  if (cached !== undefined) return cached;
  const own = new Map<string, ts.VariableDeclaration | null>();
  const bind = (name: ts.BindingName, decl: ts.VariableDeclaration | null): void => {
    if (ts.isIdentifier(name)) {
      if (!own.has(name.text)) own.set(name.text, decl);
      return;
    }
    for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name, null);
  };
  const bindList = (list: ts.VariableDeclarationList): void => {
    for (const decl of list.declarations) bind(decl.name, ts.isIdentifier(decl.name) ? decl : null);
  };
  const statements =
    ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope)
      ? scope.statements
      : ts.isCaseBlock(scope)
        ? scope.clauses.flatMap((clause) => [...clause.statements])
        : [];
  for (const statement of statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.BlockScoped) {
      bindList(statement.declarationList);
    } else if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && statement.name) {
      if (!own.has(statement.name.text)) own.set(statement.name.text, null);
    }
  }
  if ((ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) && scope.initializer) {
    if (ts.isVariableDeclarationList(scope.initializer) && scope.initializer.flags & ts.NodeFlags.BlockScoped) {
      bindList(scope.initializer);
    }
  }
  const caught = ts.isCatchClause(scope) ? scope.variableDeclaration : undefined;
  if (caught) bind(caught.name, ts.isIdentifier(caught.name) ? caught : null);
  if (ts.isFunctionLike(scope) || ts.isSourceFile(scope)) {
    for (const param of ts.isFunctionLike(scope) ? scope.parameters : []) bind(param.name, null);
    const vars = (node: ts.Node): void => {
      if (node !== scope && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) bindList(node);
      ts.forEachChild(node, vars);
    };
    vars(scope);
  }
  scopeOwnBindingCache.set(scope, own);
  return own;
}

/**
 * (#7624) The `VariableDeclaration` that `name` denotes at `from`, resolved through the enclosing scopes up to the
 * enclosing function (or the source file): the first scope that binds the name wins, so a same-named declaration
 * in a block that does not enclose `from` is never taken. `undefined` when the name is bound by something else
 * (a parameter, a pattern, a function or class) or not inside this function.
 */
export function visibleVariableDeclaration(from: ts.Node, name: string): ts.VariableDeclaration | undefined {
  for (let scope = from.parent; scope !== undefined; scope = scope.parent) {
    const own = scopeOwnBindings(scope);
    if (own.has(name)) return own.get(name) ?? undefined;
    if (ts.isFunctionLike(scope) || ts.isSourceFile(scope)) return undefined;
  }
  return undefined;
}

const earlyObservedCache = new WeakMap<ts.Block | ts.CaseBlock, ReadonlySet<ts.VariableDeclaration>>();

/**
 * (#7624) The `let`/`const` declarations of `scope` itself that can be observed before their declaration runs: a
 * reference precedes it, or a closure refers to it that is a hoisted function declaration or is created before the
 * declaration. Their binding must exist from the scope's entry and, when the scope runs repeatedly, start each entry
 * in its TDZ. A closure created after its declaration captures the binding where it already exists.
 */
export function earlyObservedDeclarations(scope: ts.Block | ts.CaseBlock): ReadonlySet<ts.VariableDeclaration> {
  const cached = earlyObservedCache.get(scope);
  if (cached !== undefined) return cached;
  const own = scopeOwnBindings(scope);
  const observed = new Set<ts.VariableDeclaration>();
  // `closure`: the outermost closure the node is in, which is where (and so when) it observes the binding.
  const visit = (node: ts.Node, closure: ts.Node | undefined): void => {
    const decl = ts.isIdentifier(node) ? own.get(node.text) : undefined;
    if (decl && ts.isIdentifier(node) && isAnnexBValueReference(node)) {
      const from = closure ?? node;
      const early = ts.isFunctionDeclaration(from) || from.getEnd() <= decl.getStart();
      if (early && !shadowedBelow(node, scope, node.text)) observed.add(decl);
    }
    const inner = closure ?? (ts.isFunctionLike(node) ? node : undefined);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  ts.forEachChild(scope, (child) => visit(child, undefined));
  earlyObservedCache.set(scope, observed);
  return observed;
}

/** Whether a scope between `node` and `scope` (closures included) binds `name` itself. */
function shadowedBelow(node: ts.Node, scope: ts.Node, name: string): boolean {
  for (let n = node.parent; n !== undefined && n !== scope; n = n.parent)
    if (scopeOwnBindings(n).has(name)) return true;
  return false;
}

/** (#7624) Whether `node` can run more than once per call of its function: it lies in a loop of that function. */
export function runsRepeatedly(node: ts.Node): boolean {
  for (let n = node.parent; n !== undefined && !ts.isFunctionLike(n) && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isIterationStatement(n, false)) return true;
  }
  return false;
}
