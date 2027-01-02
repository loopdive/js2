// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8828) Which `import` and `export … from` statements request a module at run time (§16.2.1.4 ModuleRequests). In a
 * JavaScript file each does. A TypeScript file is what tsc emits for it by default (`verbatimModuleSyntax` off): a
 * binding no code uses as a value goes, and a statement that loses its last binding goes with it. The emitter's own
 * answer (`isReferencedAliasDeclaration`) is internal and needs a full check of the file.
 */
import { ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";
import { identifierValueSymbol } from "./binding-writes.js";
import { isValueReference } from "./intrinsic-prototype-writes.js";
import { nodesOf } from "./syntax-nodes.js";

export type RequestsModule = (statement: ts.Statement) => boolean;

const requestsByChecker = new WeakMap<ts.TypeChecker, RequestsModule>();

/** The one answer for the program of `checker`, which the evaluation order and the import graph share. */
export function moduleRequests(checker: ts.TypeChecker): RequestsModule {
  let requests = requestsByChecker.get(checker);
  if (!requests) requestsByChecker.set(checker, (requests = createModuleRequests(checker)));
  return requests;
}

/**
 * (#11108) {@link moduleRequests} for a program without a checker. It may answer true where that one knows better: for a
 * name that a local one hides, for a type that is used like a value, and for a re-export that does not say it is a type.
 */
export function moduleRequestsBySyntax(): RequestsModule {
  const usedIn = oncePerFile(namesUsedAsValues);
  return requestsWith(
    (binding) => !ts.isTypeOnlyImportOrExportDeclaration(binding) && usedIn(binding).has(binding.name!.text),
    (specifier) => !specifier.isTypeOnly,
  );
}

function createModuleRequests(checker: ts.TypeChecker): RequestsModule {
  const usedIn = oncePerFile((source) => importsUsedAsValues(checker, source));
  return requestsWith(
    (binding) => usedIn(binding).has(checker.getSymbolAtLocation(binding.name!)!),
    ({ name }) => namesValue(checker, checker.getSymbolAtLocation(name)),
  );
}

type ImportBinding = ts.ImportClause | ts.NamespaceImport | ts.ImportSpecifier;

/** Walks a TypeScript file once, when the first import of names in it is asked about. */
function oncePerFile<T>(answer: (source: ts.SourceFile) => T): (node: ts.Node) => T {
  const answers = new Map<ts.SourceFile, T>();
  return (node) => {
    const source = node.getSourceFile();
    if (!answers.has(source)) answers.set(source, answer(source));
    return answers.get(source)!;
  };
}

const requestsWith =
  (isUsed: (binding: ImportBinding) => boolean, isValue: (specifier: ts.ExportSpecifier) => boolean): RequestsModule =>
  (statement) => {
    if (statement.flags & ts.NodeFlags.JavaScriptFile) return true;
    if (ts.isImportDeclaration(statement))
      return !statement.importClause || importedBindings(statement.importClause).some(isUsed);
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier) return true;
    if (statement.isTypeOnly) return false;
    const { exportClause } = statement;
    if (!exportClause || ts.isNamespaceExport(exportClause)) return true;
    return exportClause.elements.some(isValue);
  };

/** The names whose import `source` may keep for a value: what {@link importsUsedAsValues} asks the checker about. */
function namesUsedAsValues(source: ts.SourceFile): ReadonlySet<string> {
  const mayKeep = (node: ts.Node): node is ts.Identifier =>
    ts.isIdentifier(node) &&
    (isValueReference(node) || namesMember(node) || startsAlias(node) || ts.isExportSpecifier(node.parent));
  const namesOther = (node: ts.Node): boolean =>
    ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined);
  const names = new Set(nodesOf(source, mayKeep, namesOther).map(({ text }) => text));
  return nodesOf(source, isJsx).length > 0 ? names.add("React") : names;
}

/** Whether `name` is the `N` of `import Q = N.q`. */
function startsAlias(name: ts.Node): boolean {
  let whole = name;
  while (ts.isQualifiedName(whole.parent) && whole.parent.left === whole) whole = whole.parent;
  return ts.isImportEqualsDeclaration(whole.parent);
}

/**
 * (#9018) What tsc leaves out of the imports and exports of `source`: a statement, or a binding of one it keeps. Only for
 * a TypeScript file.
 */
export function erasedModuleSyntax(checker: ts.TypeChecker, source: ts.SourceFile): readonly ts.Node[] {
  const requests = moduleRequests(checker);
  const used = importsUsedAsValues(checker, source);
  return source.statements.flatMap((statement): readonly ts.Node[] => {
    if (ts.isImportDeclaration(statement)) {
      if (!requests(statement)) return [statement];
      const bindings = statement.importClause ? importedBindings(statement.importClause) : [];
      const erased = bindings.filter(({ name }) => !used.has(checker.getSymbolAtLocation(name!)!));
      return erased.map((binding) => (ts.isImportClause(binding) ? binding.name! : binding));
    }
    if (ts.isExportAssignment(statement)) return exportsType(checker, statement) ? [statement] : [];
    if (!ts.isExportDeclaration(statement)) return [];
    if (statement.isTypeOnly || !requests(statement)) return [statement];
    const { exportClause } = statement;
    if (!exportClause || ts.isNamespaceExport(exportClause)) return [];
    return exportClause.elements.filter(({ name }) => !namesValue(checker, checker.getSymbolAtLocation(name)));
  });
}

const exportsType = (checker: ts.TypeChecker, { expression }: ts.ExportAssignment): boolean =>
  ts.isIdentifier(expression) && !namesValue(checker, exportedBy(checker, expression));

/** What `export default name` exports. A type and an exported value of one name are two symbols, of which it is the value. */
const exportedBy = (checker: ts.TypeChecker, name: ts.Identifier): ts.Symbol | undefined =>
  checker.resolveName(name.text, name, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false) ??
  checker.getSymbolAtLocation(name);

function importedBindings(clause: ts.ImportClause): ImportBinding[] {
  const { namedBindings } = clause;
  const named = !namedBindings ? [] : ts.isNamespaceImport(namedBindings) ? [namedBindings] : namedBindings.elements;
  return clause.name ? [clause, ...named] : [...named];
}

/** The names that an `import * as name` of `source` declares. */
export const importedNamespaces = (source: ts.SourceFile): readonly ts.Identifier[] =>
  source.statements.flatMap((statement) => {
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
    return bindings && ts.isNamespaceImport(bindings) ? [bindings.name] : [];
  });

/** The import bindings of `source` that code of it reads or exports, and that name a value. */
function importsUsedAsValues(checker: ts.TypeChecker, source: ts.SourceFile): ReadonlySet<ts.Symbol> {
  const clauses = source.statements.flatMap((node) => (ts.isImportDeclaration(node) && node.importClause) || []);
  const aliases = source.statements.filter(ts.isImportEqualsDeclaration);
  const names = new Map([...clauses.flatMap(importedBindings), ...aliases].map(({ name }) => [name!.text, name!]));
  const used = new Set<ts.Symbol>();
  const add = (symbol: ts.Symbol | undefined): void => {
    if (!symbol || used.has(symbol) || !namesValue(checker, symbol)) return;
    used.add(symbol);
    // `import Q = N.q` uses `N` where `Q` is used.
    const alias = symbol.declarations?.find(ts.isImportEqualsDeclaration);
    let first: ts.Node | undefined = alias?.moduleReference;
    while (first && ts.isQualifiedName(first)) first = first.left;
    const binding = first && ts.isIdentifier(first) && names.get(first.text);
    if (binding) add(checker.getSymbolAtLocation(binding));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || (ts.canHaveModifiers(node) && isAmbientDeclaration(node))) return;
    if (ts.isImportEqualsDeclaration(node)) {
      if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) add(checker.getSymbolAtLocation(node.name));
      return;
    }
    if (ts.isExportSpecifier(node)) {
      if (!ts.isTypeOnlyImportOrExportDeclaration(node)) add(checker.getExportSpecifierLocalTargetSymbol(node));
    } else if (ts.isIdentifier(node) && names.has(node.text) && (isValueReference(node) || namesMember(node)))
      add(identifierValueSymbol(checker, node));
    // What a compiler makes of JSX can call it.
    if (isJsx(node) && names.has("React")) add(checker.getSymbolAtLocation(names.get("React")!));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return used;
}

const isJsx = (node: ts.Node): boolean =>
  ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

/** The `ns.key` or `key` of a computed member name `[ns.key]`: tsc counts it as used in an interface too. */
function namesMember(node: ts.Expression): boolean {
  let name = node;
  while (ts.isPropertyAccessExpression(name.parent) && name.parent.expression === name) name = name.parent;
  return ts.isComputedPropertyName(name.parent);
}

/** What a name keeps its import for. The uses of a `const enum` are replaced by its values. */
const EMITTED_VALUE = ts.SymbolFlags.Value & ~ts.SymbolFlags.ConstEnum;

/** Whether `symbol` leads to a value, through no `import type` or `export type`. A name nothing declares counts. */
export function namesValue(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): boolean {
  const seen = new Set<ts.Symbol>();
  const target = (alias: ts.Symbol): ts.Symbol | undefined => {
    const assigned = alias.declarations?.find(ts.isExportAssignment)?.expression;
    return assigned && ts.isIdentifier(assigned)
      ? exportedBy(checker, assigned)
      : checker.getImmediateAliasedSymbol(alias);
  };
  for (let next = symbol; next && !seen.has(next); next = target(next)) {
    if (next.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return false;
    if ((next.flags & ts.SymbolFlags.Alias) === 0) return (next.flags & EMITTED_VALUE) !== 0;
    seen.add(next);
  }
  return true;
}
