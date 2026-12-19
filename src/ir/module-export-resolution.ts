// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../ts-api.js";

/**
 * (#8093) Export resolution over the program's own modules (§16.2.1.6.3 ResolveExport), the one answer the call graph,
 * the value-read census, the Prepared resolver and the Prepared import refusals ask for a namespace import's member
 * and an import binding. The TS checker cannot be asked instead: for a name two `export *` provide it keeps the first,
 * where the spec answers "ambiguous". #8164 folds the call graph's own export choice and the checker-alias reads of
 * named and default imports into it.
 */

/**
 * What a name resolves to: the declaration of the one binding it names (for `export default <expression>` its
 * statement, which holds the `*default*` binding), or why it names none. `unmodelled`: a namespace binding
 * (`export * as ns`), a module outside the program, or a declaration this resolution does not read.
 */
export type ExportResolution = ts.Declaration | "missing" | "ambiguous" | "unmodelled";

export function isResolvedBinding(resolution: ExportResolution): resolution is ts.Declaration {
  return typeof resolution !== "string";
}

/** One program's export resolution, built once per program and memoized per (module, name). */
export interface ModuleExports {
  /** The program module `specifier` names. */
  moduleOf(specifier: ts.Expression | undefined): ts.SourceFile | undefined;
  resolve(module: ts.SourceFile, name: string): ExportResolution;
  /** `ns.name`'s resolution for `ns` a namespace import of a program module; undefined for any other access. */
  namespaceMember(access: ts.PropertyAccessExpression): ExportResolution | undefined;
  /** An import binding's resolution, for an import of a program module. */
  importBinding(binding: ts.ImportClause | ts.ImportSpecifier): ExportResolution | undefined;
  /**
   * Whether `module` lies on an import cycle with another module. A module on none evaluates after every module it
   * imports and before every module that imports it (§16.2.1.5.3.1 InnerModuleEvaluation), so no code of its runs
   * before an import of it is initialized.
   */
  onImportCycle(module: ts.SourceFile): boolean;
}

export function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  try {
    return checker.getSymbolAtLocation(node);
  } catch {
    return undefined;
  }
}

export function createModuleExports(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): ModuleExports {
  const programSources = new Set(sourceFiles);
  const moduleOf = (specifier: ts.Expression | undefined): ts.SourceFile | undefined => {
    const moduleSymbol = specifier && symbolAt(checker, specifier);
    return [moduleSymbol?.valueDeclaration, ...(moduleSymbol?.declarations ?? [])].find(
      (declaration): declaration is ts.SourceFile =>
        declaration !== undefined && ts.isSourceFile(declaration) && programSources.has(declaration),
    );
  };
  const memo = new Map<ts.SourceFile, Map<string, ExportResolution>>();
  const resolve = (module: ts.SourceFile, name: string): ExportResolution => {
    let byName = memo.get(module);
    if (!byName) memo.set(module, (byName = new Map()));
    let resolution = byName.get(name);
    if (resolution === undefined) byName.set(name, (resolution = resolveExport(checker, moduleOf, module, name)));
    return resolution;
  };
  let cyclic: ReadonlySet<ts.SourceFile> | undefined;
  return {
    moduleOf,
    resolve,
    namespaceMember(access) {
      if (!ts.isIdentifier(access.expression) || !ts.isIdentifier(access.name)) return undefined;
      const namespace = symbolAt(checker, access.expression)?.declarations?.find(ts.isNamespaceImport);
      const module = namespace && moduleOf(namespace.parent.parent.moduleSpecifier);
      return module && resolve(module, access.name.text);
    },
    importBinding(binding) {
      const declaration = ts.isImportClause(binding) ? binding.parent : binding.parent.parent.parent;
      const module = moduleOf(declaration.moduleSpecifier);
      return module && resolve(module, importedName(binding));
    },
    onImportCycle(module) {
      cyclic ??= modulesOnImportCycles(sourceFiles, moduleOf);
      return cyclic.has(module);
    },
  };
}

function importedName(binding: ts.ImportClause | ts.ImportSpecifier): string {
  return ts.isImportClause(binding) ? "default" : (binding.propertyName ?? binding.name).text;
}

type ModuleOf = (specifier: ts.Expression | undefined) => ts.SourceFile | undefined;

/** The modules on a cycle of the program's import graph (a module importing only itself is on none). */
function modulesOnImportCycles(sourceFiles: readonly ts.SourceFile[], moduleOf: ModuleOf): ReadonlySet<ts.SourceFile> {
  const imports = new Map(
    sourceFiles.map((source) => [
      source,
      source.statements.flatMap((statement) => {
        const imported =
          (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
          moduleOf(statement.moduleSpecifier);
        return imported && imported !== source ? [imported] : [];
      }),
    ]),
  );
  const reaches = (from: ts.SourceFile, to: ts.SourceFile): boolean => {
    const seen = new Set<ts.SourceFile>();
    const pending = [...(imports.get(from) ?? [])];
    for (let next = pending.pop(); next; next = pending.pop()) {
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...(imports.get(next) ?? []));
    }
    return false;
  };
  return new Set(sourceFiles.filter((source) => reaches(source, source)));
}

function resolveExport(
  checker: ts.TypeChecker,
  moduleOf: ModuleOf,
  module: ts.SourceFile,
  name: string,
  resolveSet = new Set<string>(),
): ExportResolution {
  const key = `${module.fileName}\u0000${name}`;
  if (resolveSet.has(key)) return "missing"; // a circular import request
  resolveSet.add(key);
  const resolveIn = (specifier: ts.Expression | undefined, importName: string): ExportResolution => {
    const target = moduleOf(specifier);
    return target ? resolveExport(checker, moduleOf, target, importName, resolveSet) : "unmodelled";
  };
  for (const statement of module.statements) {
    const local = localExport(checker, statement, name, resolveIn);
    if (local !== "missing") return local;
  }
  if (name === "default") return "missing"; // `export *` provides no default
  let starResolution: ExportResolution = "missing";
  for (const statement of module.statements) {
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly || statement.exportClause) continue;
    const resolution = resolveIn(statement.moduleSpecifier, name);
    if (resolution === "missing") continue;
    if (!isResolvedBinding(resolution)) return resolution;
    if (starResolution !== "missing" && starResolution !== resolution) return "ambiguous";
    starResolution = resolution;
  }
  return starResolution;
}

/** `statement`'s own export entry of `name`, if it has one (§16.2.1.6.2's local and indirect export entries). */
function localExport(
  checker: ts.TypeChecker,
  statement: ts.Statement,
  name: string,
  resolveIn: (specifier: ts.Expression | undefined, importName: string) => ExportResolution,
): ExportResolution {
  if (ts.isExportAssignment(statement)) return !statement.isExportEquals && name === "default" ? statement : "missing";
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly || !statement.exportClause) return "missing";
    if (ts.isNamespaceExport(statement.exportClause))
      return statement.exportClause.name.text === name ? "unmodelled" : "missing";
    const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
    if (!specifier || specifier.isTypeOnly) return "missing";
    const localName = (specifier.propertyName ?? specifier.name).text;
    if (statement.moduleSpecifier) return resolveIn(statement.moduleSpecifier, localName);
    const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
    const imported = symbol?.declarations?.find(
      (declaration): declaration is ts.ImportClause | ts.ImportSpecifier =>
        ts.isImportSpecifier(declaration) || ts.isImportClause(declaration),
    );
    if (!imported) return symbol?.valueDeclaration ?? "unmodelled";
    const declaration = ts.isImportClause(imported) ? imported.parent : imported.parent.parent.parent;
    return resolveIn(declaration.moduleSpecifier, importedName(imported));
  }
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return "missing";
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    return (isDefault ? "default" : statement.name?.text) === name ? statement : "missing";
  }
  if (ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement))
    return statement.name.text === name ? "unmodelled" : "missing";
  if (!ts.isVariableStatement(statement)) return "missing";
  for (const declaration of statement.declarationList.declarations) {
    const identifier = bindingIdentifier(declaration.name, name);
    if (identifier) return checker.getSymbolAtLocation(identifier)?.valueDeclaration ?? "unmodelled";
  }
  return "missing";
}

function bindingIdentifier(name: ts.BindingName, text: string): ts.Identifier | undefined {
  if (ts.isIdentifier(name)) return name.text === text ? name : undefined;
  for (const element of name.elements) {
    const found = ts.isOmittedExpression(element) ? undefined : bindingIdentifier(element.name, text);
    if (found) return found;
  }
  return undefined;
}
