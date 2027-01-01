// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a file reads a variable that it does not declare itself. */
import { ts } from "../ts-api.js";
import { globalMember, globalObjectNames } from "./global-object.js";
import { isMemberName } from "./module-names.js";

const isFunctionScope = (node: ts.Node): boolean => ts.isFunctionLike(node) || ts.isSourceFile(node);

const isBlockScope = (node: ts.Node): boolean =>
  isFunctionScope(node) ||
  ts.isBlock(node) ||
  ts.isModuleBlock(node) ||
  ts.isCaseBlock(node) ||
  ts.isCatchClause(node) ||
  ts.isIterationStatement(node, false);

const isAmbient = (node: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) !== 0;

/** Where the name of `declaration` is known. */
function scopeOf(declaration: ts.Declaration): ts.Node {
  // The name of an expression is its own.
  if (ts.isFunctionExpression(declaration) || ts.isClassExpression(declaration)) return declaration;
  let variable: ts.Node = declaration;
  while (ts.isBindingElement(variable)) variable = variable.parent.parent;
  const isVar =
    ts.isVariableDeclaration(variable) && (ts.getCombinedNodeFlags(variable) & ts.NodeFlags.BlockScoped) === 0;
  const isCaught = ts.isCatchClause(variable.parent);
  return ts.findAncestor(variable.parent, isVar && !isCaught ? isFunctionScope : isBlockScope)!;
}

const isDeclaration = (node: ts.Node): node is ts.Declaration =>
  ts.isVariableDeclaration(node) ||
  ts.isBindingElement(node) ||
  ts.isParameter(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isClassLike(node) ||
  ts.isEnumDeclaration(node) ||
  ts.isImportClause(node) ||
  ts.isNamespaceImport(node) ||
  ts.isImportSpecifier(node);

const scopesByName = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Node[]>>();

/** Where each name that `source` declares is known. */
function declaredScopes(source: ts.SourceFile): ReadonlyMap<string, readonly ts.Node[]> {
  const known = scopesByName.get(source);
  if (known) return known;
  const scopes = new Map<string, ts.Node[]>();
  const visit = (node: ts.Node): void => {
    const name = isDeclaration(node) ? ts.getNameOfDeclaration(node) : undefined;
    if (name && ts.isIdentifier(name)) {
      const same = scopes.get(name.text);
      const scope = scopeOf(node as ts.Declaration);
      if (same) same.push(scope);
      else scopes.set(name.text, [scope]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  scopesByName.set(source, scopes);
  return scopes;
}

/** Where the variable that `name` stands for is known. */
export function scopeOfVariable(name: ts.Identifier): ts.Node {
  const source = name.getSourceFile();
  const around = (declaredScopes(source).get(name.text) ?? []).filter(
    (scope) => scope.pos <= name.pos && name.end <= scope.end,
  );
  return around.reduce(
    (inner, scope) => (scope.pos >= inner.pos && scope.end <= inner.end ? scope : inner),
    source as ts.Node,
  );
}

/** Where `source` reads the global `name`. */
function globalReads(source: ts.SourceFile, name: string): readonly ts.Identifier[] {
  const scopes: ts.Node[] = [];
  const reads: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const { parent } = node;
      if (isDeclaration(parent) && ts.getNameOfDeclaration(parent) === node) {
        if (!isAmbient(parent)) scopes.push(scopeOf(parent));
      } else if (!isMemberName(node) && !ts.isPartOfTypeNode(node) && !ts.isTypeQueryNode(parent)) reads.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads.filter((read) => !scopes.some((scope) => scope.pos <= read.pos && read.end <= scope.end));
}

/** Whether `source` reads the global `name`. */
export const readsGlobal = (source: ts.SourceFile, name: string): boolean => globalReads(source, name).length > 0;

/** Where `source` reads the global `name`, also as a member of the global object. */
export function allGlobalReads(source: ts.SourceFile, name: string): readonly ts.Node[] {
  const reads: ts.Node[] = [...globalReads(source, name)];
  const globalObject = globalObjectNames(source);
  const visit = (node: ts.Node): void => {
    if (globalMember(node, globalObject) === name) reads.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}
