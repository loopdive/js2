// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * §16.2.1.6.3 ResolveExport and GetExportedNames over the syntax of modules. Who asks says what a name of a module's own
 * scope is: the checker (`module-export-resolution.ts`), or (#10129) the statements alone (`ir-option/module-graph.ts`).
 */
import { ts } from "../../ts-api.js";
import { isResolvedBinding, type ExportResolution } from "./export-resolution.js";

export type ImportBinding = ts.ImportClause | ts.ImportSpecifier;

export const isImportBinding = (node: ts.Node): node is ImportBinding =>
  ts.isImportSpecifier(node) || ts.isImportClause(node);

export type ModuleOf = (specifier: ts.Expression | undefined) => ts.SourceFile | undefined;

export interface ModuleScopes {
  /** The program module `specifier` names. */
  readonly moduleOf: ModuleOf;
  /** What `export { specifier }` without a module names in its own: an import, or the declaration of a value. */
  exported(specifier: ts.ExportSpecifier): ts.Declaration | undefined;
  /** The declaration of the value that `identifier`, the name in an exported declaration, stands for. */
  declared(identifier: ts.Identifier): ts.Declaration | undefined;
}

/** Export resolution, memoized per (module, name). */
export function exportsOf(scopes: ModuleScopes) {
  const memo = new Map<ts.SourceFile, Map<string, ExportResolution>>();
  const resolve = (module: ts.SourceFile, name: string): ExportResolution => {
    let byName = memo.get(module);
    if (!byName) memo.set(module, (byName = new Map()));
    let resolution = byName.get(name);
    if (resolution === undefined) byName.set(name, (resolution = resolveExport(scopes, module, name)));
    return resolution;
  };
  const exportedNames = (module: ts.SourceFile): readonly string[] =>
    [...exportedNamesOf(scopes.moduleOf, module)]
      .filter((name) => isResolvedBinding(resolve(module, name)) || resolve(module, name) === "unmodelled")
      .sort((a, b) => (a < b ? -1 : 1));
  return { resolve, exportedNames };
}

export function importedName(binding: ImportBinding): string {
  return ts.isImportClause(binding) ? "default" : (binding.propertyName ?? binding.name).text;
}

/** §16.2.1.6.2 GetExportedNames: `module`'s own export entries, then the names of each `export *`, `default` excluded. */
function exportedNamesOf(moduleOf: ModuleOf, module: ts.SourceFile, seen = new Set<ts.SourceFile>()): Set<string> {
  const names = new Set<string>();
  if (seen.has(module)) return names;
  seen.add(module);
  for (const statement of module.statements) {
    for (const name of ownExportedNames(statement)) names.add(name);
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly || statement.exportClause) continue;
    const target = moduleOf(statement.moduleSpecifier);
    for (const name of target ? exportedNamesOf(moduleOf, target, seen) : []) if (name !== "default") names.add(name);
  }
  return names;
}

/** The names of `statement`'s own export entries, those {@link localExport} resolves. */
function ownExportedNames(statement: ts.Statement): readonly string[] {
  if (ts.isExportAssignment(statement)) return statement.isExportEquals ? [] : ["default"];
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.isTypeOnly ? undefined : statement.exportClause;
    if (!clause) return [];
    if (ts.isNamespaceExport(clause)) return [clause.name.text];
    return clause.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text);
  }
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return [];
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return [];
  if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return ["default"];
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap(({ name }) => boundIdentifiers(name).map(({ text }) => text));
  const { name } = statement as ts.DeclarationStatement;
  return name && ts.isIdentifier(name) ? [name.text] : [];
}

function hasModifier(statement: ts.Statement, kind: ts.SyntaxKind): boolean {
  return (
    ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === kind) === true
  );
}

function resolveExport(
  scopes: ModuleScopes,
  module: ts.SourceFile,
  name: string,
  resolveSet = new Set<string>(),
): ExportResolution {
  const key = `${module.fileName}\u0000${name}`;
  if (resolveSet.has(key)) return "missing"; // a circular import request
  resolveSet.add(key);
  const resolveIn = (specifier: ts.Expression | undefined, importName: string): ExportResolution => {
    const target = scopes.moduleOf(specifier);
    return target ? resolveExport(scopes, target, importName, resolveSet) : "unmodelled";
  };
  // A type may share its name with a value (`export interface T`, `export const T`): the value is the binding.
  let named: ExportResolution = "missing";
  for (const statement of module.statements) {
    const local = localExport(scopes, statement, name, resolveIn);
    if (local !== "missing" && local !== "unmodelled") return local;
    if (local === "unmodelled") named = local;
  }
  if (named !== "missing" || name === "default") return named; // `export *` provides no default
  let typeResolution: ExportResolution = "missing";
  let starResolution: ExportResolution = "missing";
  for (const statement of module.statements) {
    if (!ts.isExportDeclaration(statement) || statement.exportClause) continue;
    const resolution = resolveIn(statement.moduleSpecifier, name);
    if (resolution === "missing") continue;
    if (statement.isTypeOnly) {
      typeResolution = "unmodelled";
      continue;
    }
    if (!isResolvedBinding(resolution)) return resolution;
    if (starResolution !== "missing" && starResolution !== resolution) return "ambiguous";
    starResolution = resolution;
  }
  return starResolution === "missing" ? typeResolution : starResolution;
}

/** `statement`'s own export entry of `name`, if it has one (§16.2.1.6.2's local and indirect export entries). */
function localExport(
  scopes: ModuleScopes,
  statement: ts.Statement,
  name: string,
  resolveIn: (specifier: ts.Expression | undefined, importName: string) => ExportResolution,
): ExportResolution {
  if (ts.isExportAssignment(statement)) {
    if (statement.isExportEquals) return "unmodelled";
    return name === "default" ? statement : "missing";
  }
  if (ts.isExportDeclaration(statement)) {
    if (!statement.exportClause) return "missing";
    if (ts.isNamespaceExport(statement.exportClause))
      return statement.exportClause.name.text === name
        ? (scopes.moduleOf(statement.moduleSpecifier) ?? "unmodelled")
        : "missing";
    const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
    if (!specifier) return "missing";
    if (statement.isTypeOnly || specifier.isTypeOnly) return "unmodelled";
    const localName = (specifier.propertyName ?? specifier.name).text;
    if (statement.moduleSpecifier) return resolveIn(statement.moduleSpecifier, localName);
    const local = scopes.exported(specifier);
    if (!local) return "unmodelled";
    if (ts.isNamespaceImport(local)) return scopes.moduleOf(local.parent.parent.moduleSpecifier) ?? "unmodelled";
    if (!isImportBinding(local)) return local;
    const declaration = ts.isImportClause(local) ? local.parent : local.parent.parent.parent;
    return resolveIn(declaration.moduleSpecifier, importedName(local));
  }
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return "missing";
  const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
  const isNamed = (declared: { readonly text: string } | undefined): boolean =>
    (isDefault ? "default" : declared?.text) === name;
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
    return isNamed(statement.name) ? statement : "missing";
  if (
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement)
  )
    return isNamed(statement.name) ? "unmodelled" : "missing";
  if (!ts.isVariableStatement(statement)) return "missing";
  for (const declaration of statement.declarationList.declarations) {
    const identifier = boundIdentifiers(declaration.name).find(({ text }) => text === name);
    if (identifier) return scopes.declared(identifier) ?? "unmodelled";
  }
  return "missing";
}

/** The identifiers a binding name declares. */
export function boundIdentifiers(name: ts.BindingName): readonly ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundIdentifiers(element.name)));
}
