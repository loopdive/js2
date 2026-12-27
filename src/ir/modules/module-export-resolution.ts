// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { occurrenceIsWriteTarget } from "../../shared/binding-writes.js";
import {
  isJsonFileModule,
  moduleBesideScript,
  moduleFile,
  typedModuleName,
} from "../../shared/contracts/typed-module.js";
import { requestedType } from "../../shared/requested-module.js";
import { functionLikeReferencesOwnThis } from "../../shared/body-references-own-this.js";
import { callReadsBinding } from "./module-binding-script-var.js";
import { bindingsReadEarly } from "./early-binding-reads.js";
import { isResolvedBinding, type ExportResolution } from "./export-resolution.js";
import { moduleRequests, type RequestsModule } from "../../shared/module-requests.js";
export { isResolvedBinding, type ExportResolution };

/**
 * (#8093) Export resolution over the program's own modules (§16.2.1.6.3 ResolveExport), the one answer the call graph,
 * the value-read census, the Prepared resolver and the Prepared import refusals ask for a namespace import's member
 * and an import binding. The TS checker cannot be asked instead: for a name two `export *` provide it keeps the first,
 * where the spec answers "ambiguous". #8164 folds the call graph's own export choice and the checker-alias reads of
 * named and default imports into it.
 */

export type ImportBinding = ts.ImportClause | ts.ImportSpecifier;

export const isImportBinding = (node: ts.Node): node is ImportBinding =>
  ts.isImportSpecifier(node) || ts.isImportClause(node);

/** One program's export resolution, built once per program and memoized per (module, name). */
export interface ModuleExports {
  /** The program module `specifier` names. */
  moduleOf(specifier: ts.Expression | undefined): ts.SourceFile | undefined;
  resolve(module: ts.SourceFile, name: string): ExportResolution;
  /**
   * (#8162) The names of `module`'s namespace (§16.2.1.10 GetModuleNamespace), in code unit order: those
   * GetExportedNames lists that resolve to one binding, or that this resolution cannot follow (`unmodelled`).
   */
  exportedNames(module: ts.SourceFile): readonly string[];
  /** `ns.name`'s resolution for `ns` a namespace import of a program module; undefined for any other access. */
  namespaceMember(access: ts.PropertyAccessExpression): ExportResolution | undefined;
  /**
   * (#8162) Whether `reference`, a namespace import, is read as its object, and not only as the base of a member read
   * that names an export or a call that needs no receiver (`callsWithReceiver`). A write or a delete of a member asks
   * the object, whose answer is a TypeError.
   */
  readsNamespaceObject(reference: ts.Identifier): boolean;
  /** An import binding's resolution, for an import of a program module. */
  importBinding(binding: ImportBinding): ExportResolution | undefined;
  /**
   * The declaration of the value that `symbol`, an import, leads to. The checker's answer, and this resolution's where
   * the checker finds none: a name that comes back to its own module through an import cycle, or that two `export *`
   * lead to one namespace.
   */
  importedDeclaration(symbol: ts.Symbol): ts.Declaration | undefined;
  /**
   * Whether code of `module` can run before a module it imports has run: `module` lies on an import cycle, or a
   * module on one imports it, directly or not. Outside a cycle a module evaluates after every module it imports
   * (§16.2.1.5.3.1 InnerModuleEvaluation), but its functions exist from link time (§16.2.1.6.4
   * InitializeEnvironment), so a module on a cycle that runs before its own imports can call them. Any other caller
   * of them evaluates after `module`'s imports: to reach a function it imports `module`, or gets the function from
   * code that ran after `module`'s imports.
   */
  mayRunBeforeItsImports(module: ts.SourceFile): boolean;
  /**
   * Whether an import may read a binding of `module` before the module's code initialized it: from another module
   * (`mayRunBeforeItsImports`), or from `module`, where it imports itself. No for a source outside the program.
   */
  importsMayReadEarly(module: ts.SourceFile): boolean;
  /** (#9042) Whether code may read the binding `declaration` declares before its module has run (`bindingsReadEarly`). */
  mayBeReadEarly(declaration: ts.Declaration): boolean;
}

export function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  try {
    return checker.getSymbolAtLocation(node);
  } catch {
    return undefined;
  }
}

/** The module the checker resolves a specifier to, which is the same for each of its requests in one source. */
export function checkedModule(checker: ts.TypeChecker, specifier: ts.Expression): ts.SourceFile | undefined {
  const moduleSymbol = symbolAt(checker, specifier);
  return [moduleSymbol?.valueDeclaration, ...(moduleSymbol?.declarations ?? [])].find(
    (declaration): declaration is ts.SourceFile => declaration !== undefined && ts.isSourceFile(declaration),
  );
}

/** The module of `sourceFiles` a specifier names, (#9014) under the type its attributes ask for. */
export function programModuleOf(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): ModuleOf {
  const programSources = new Map(sourceFiles.map((source) => [source.fileName, source]));
  return (specifier) => {
    const module = specifier && checkedModule(checker, specifier);
    if (!module || programSources.get(module.fileName) !== module) return undefined;
    const type = requestedType(specifier);
    if (type === "other" || (type === "json" && isJsonFileModule(module.fileName))) return module;
    const file = moduleFile(module.fileName);
    if (type !== "javascript") return programSources.get(typedModuleName(file, type));
    return programSources.get(moduleBesideScript(file)) ?? programSources.get(file);
  };
}

/** `resolvedDependencies`: the import edges the driver resolved on disk, which the checker may not know. */
export function createModuleExports(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  resolvedDependencies?: ResolvedDependencies,
): ModuleExports {
  const moduleOf = programModuleOf(checker, sourceFiles);
  const memo = new Map<ts.SourceFile, Map<string, ExportResolution>>();
  const resolve = (module: ts.SourceFile, name: string): ExportResolution => {
    let byName = memo.get(module);
    if (!byName) memo.set(module, (byName = new Map()));
    let resolution = byName.get(name);
    if (resolution === undefined) byName.set(name, (resolution = resolveExport(checker, moduleOf, module, name)));
    return resolution;
  };
  let graph: ImportGraph | undefined;
  const imports = (): ImportGraph =>
    (graph ??= importGraph(sourceFiles, moduleOf, moduleRequests(checker), resolvedDependencies));
  let early: ReadonlySet<ts.SourceFile> | undefined;
  const mayRunBeforeItsImports = (module: ts.SourceFile): boolean =>
    (early ??= modulesRunnableBeforeTheirImports(imports())).has(module);
  const namespaceMember = (access: ts.PropertyAccessExpression): ExportResolution | undefined => {
    if (!ts.isIdentifier(access.expression) || !ts.isIdentifier(access.name)) return undefined;
    const namespace = symbolAt(checker, access.expression)?.declarations?.find(ts.isNamespaceImport);
    const module = namespace && moduleOf(namespace.parent.parent.moduleSpecifier);
    return module && resolve(module, access.name.text);
  };
  const importBinding = (binding: ImportBinding): ExportResolution | undefined => {
    const declaration = ts.isImportClause(binding) ? binding.parent : binding.parent.parent.parent;
    const module = moduleOf(declaration.moduleSpecifier);
    return module && resolve(module, importedName(binding));
  };
  const importsMayReadEarly = (module: ts.SourceFile): boolean =>
    imports().get(module)?.includes(module) === true || mayRunBeforeItsImports(module);
  let earlyReads: ReadonlySet<ts.Declaration> | undefined;
  const moduleExports: ModuleExports = {
    moduleOf,
    resolve,
    exportedNames: (module) =>
      [...exportedNamesOf(moduleOf, module)]
        .filter((name) => isResolvedBinding(resolve(module, name)) || resolve(module, name) === "unmodelled")
        .sort((a, b) => (a < b ? -1 : 1)),
    namespaceMember,
    readsNamespaceObject(reference) {
      const access = reference.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== reference) return true;
      const member = namespaceMember(access);
      if (member === undefined || !isResolvedBinding(member)) return true;
      return (
        occurrenceIsWriteTarget(access, false) ||
        ts.isDeleteExpression(access.parent) ||
        callsWithReceiver(checker, access, member)
      );
    },
    importBinding,
    importedDeclaration(symbol) {
      const { valueDeclaration } = checker.getAliasedSymbol(symbol);
      if (valueDeclaration) return valueDeclaration;
      const binding = symbol.declarations?.find(isImportBinding);
      const resolution = binding && importBinding(binding);
      return resolution !== undefined && isResolvedBinding(resolution) ? resolution : undefined;
    },
    mayRunBeforeItsImports,
    importsMayReadEarly,
    mayBeReadEarly: (declaration) =>
      importsMayReadEarly(declaration.getSourceFile()) &&
      (earlyReads ??= bindingsReadEarly(checker, sourceFiles, moduleExports)).has(declaration),
  };
  return moduleExports;
}

/**
 * (#8879) Whether `access`, a member of a namespace that names the export `member`, is called with the namespace object
 * as `this` (§13.3.6.1 EvaluateCall). Only a function declaration can do without, called directly: one that reads no
 * `this` and whose binding nothing else is written to.
 */
function callsWithReceiver(
  checker: ts.TypeChecker,
  access: ts.PropertyAccessExpression,
  member: ts.Declaration,
): boolean {
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) return false;
  return (
    !ts.isFunctionDeclaration(member) ||
    ts.isOptionalChain(call) ||
    functionLikeReferencesOwnThis(member) ||
    callReadsBinding(checker, member)
  );
}

function importedName(binding: ImportBinding): string {
  return ts.isImportClause(binding) ? "default" : (binding.propertyName ?? binding.name).text;
}

/** The program module `statement` requests, an `import` or `export … from` declaration. */
export function importedModule(
  moduleOf: ModuleOf,
  requestsModule: RequestsModule,
  statement: ts.Statement,
): ts.SourceFile | undefined {
  return (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && requestsModule(statement)
    ? moduleOf(statement.moduleSpecifier)
    : undefined;
}

type ResolvedDependencies = ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
/** The program modules each module requests (`moduleRequests`), itself included. */
type ImportGraph = ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
export type ModuleOf = (specifier: ts.Expression | undefined) => ts.SourceFile | undefined;

function importGraph(
  sourceFiles: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
  requestsModule: RequestsModule,
  resolvedDependencies: ResolvedDependencies | undefined,
): ImportGraph {
  return new Map(
    sourceFiles.map((source) => {
      const imported = source.statements.map((statement) => importedModule(moduleOf, requestsModule, statement));
      const edges = [...imported, ...(resolvedDependencies?.get(source) ?? [])];
      return [source, edges.filter((edge) => edge !== undefined)];
    }),
  );
}

/**
 * The modules on a cycle of the program's import graph (a module importing only itself is on none), and the modules
 * those import, directly or not. One search per module.
 */
function modulesRunnableBeforeTheirImports(imports: ImportGraph): ReadonlySet<ts.SourceFile> {
  const reachable = (from: ts.SourceFile): Set<ts.SourceFile> => {
    const seen = new Set<ts.SourceFile>();
    const pending = (imports.get(from) ?? []).filter((imported) => imported !== from);
    for (let next = pending.pop(); next; next = pending.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...(imports.get(next) ?? []));
    }
    return seen;
  };
  const early = new Set<ts.SourceFile>();
  for (const source of imports.keys()) {
    const reached = reachable(source);
    if (reached.has(source)) for (const module of reached) early.add(module);
  }
  return early;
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
  // A type may share its name with a value (`export interface T`, `export const T`): the value is the binding.
  let named: ExportResolution = "missing";
  for (const statement of module.statements) {
    const local = localExport(checker, moduleOf, statement, name, resolveIn);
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
  checker: ts.TypeChecker,
  moduleOf: ModuleOf,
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
        ? (moduleOf(statement.moduleSpecifier) ?? "unmodelled")
        : "missing";
    const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
    if (!specifier) return "missing";
    if (statement.isTypeOnly || specifier.isTypeOnly) return "unmodelled";
    const localName = (specifier.propertyName ?? specifier.name).text;
    if (statement.moduleSpecifier) return resolveIn(statement.moduleSpecifier, localName);
    const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
    const namespace = symbol?.declarations?.find(ts.isNamespaceImport);
    if (namespace) return moduleOf(namespace.parent.parent.moduleSpecifier) ?? "unmodelled";
    const imported = symbol?.declarations?.find(isImportBinding);
    if (!imported) return symbol?.valueDeclaration ?? "unmodelled";
    const declaration = ts.isImportClause(imported) ? imported.parent : imported.parent.parent.parent;
    return resolveIn(declaration.moduleSpecifier, importedName(imported));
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
    if (identifier) return checker.getSymbolAtLocation(identifier)?.valueDeclaration ?? "unmodelled";
  }
  return "missing";
}

/** The identifiers a binding name declares. */
function boundIdentifiers(name: ts.BindingName): readonly ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundIdentifiers(element.name)));
}
