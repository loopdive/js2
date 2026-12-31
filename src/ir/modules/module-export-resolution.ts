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
import { exportsOf, type ImportBinding, importedName, isImportBinding, type ModuleOf } from "./resolve-export.js";
export { type ImportBinding, isImportBinding, type ModuleOf };
export { isResolvedBinding, type ExportResolution };

/**
 * (#8093) Export resolution over the program's own modules (§16.2.1.6.3 ResolveExport), the one answer the call graph,
 * the value-read census, the Prepared resolver and the Prepared import refusals ask for a namespace import's member
 * and an import binding. The TS checker cannot be asked instead: for a name two `export *` provide it keeps the first,
 * where the spec answers "ambiguous". #8164 folds the call graph's own export choice and the checker-alias reads of
 * named and default imports into it.
 */

/** The reference naming a module and the property read from it can occur at different source sites. */
export type NamespaceAccess = Pick<ts.PropertyAccessExpression, "expression" | "name">;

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
  namespaceMember(access: NamespaceAccess): ExportResolution | undefined;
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
  const { resolve, exportedNames } = exportsOf({
    moduleOf,
    exported(specifier) {
      const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
      const imported = symbol?.declarations?.find(ts.isNamespaceImport) ?? symbol?.declarations?.find(isImportBinding);
      return imported ?? symbol?.valueDeclaration;
    },
    declared: (identifier) => checker.getSymbolAtLocation(identifier)?.valueDeclaration,
  });
  let graph: ImportGraph | undefined;
  const imports = (): ImportGraph =>
    (graph ??= importGraph(sourceFiles, moduleOf, moduleRequests(checker), resolvedDependencies));
  let early: ReadonlySet<ts.SourceFile> | undefined;
  const mayRunBeforeItsImports = (module: ts.SourceFile): boolean =>
    (early ??= modulesRunnableBeforeTheirImports(imports())).has(module);
  const namespaceMember: ModuleExports["namespaceMember"] = (access) => {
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
    exportedNames,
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
 * those import, directly or not. Peel off modules with no remaining importers. Every survivor can follow
 * importers back to a cycle, and no member of a cycle or its dependencies can be peeled off.
 */
function modulesRunnableBeforeTheirImports(imports: ImportGraph): ReadonlySet<ts.SourceFile> {
  const incoming = new Map<ts.SourceFile, number>();
  for (const [source, dependencies] of imports)
    for (const dependency of dependencies)
      if (dependency !== source) incoming.set(dependency, (incoming.get(dependency) ?? 0) + 1);

  const pending = [...imports.keys()].filter((source) => !incoming.has(source));
  for (let source = pending.pop(); source; source = pending.pop()) {
    for (const dependency of imports.get(source) ?? []) {
      if (dependency === source) continue;
      const left = incoming.get(dependency)! - 1;
      if (left) incoming.set(dependency, left);
      else {
        incoming.delete(dependency);
        pending.push(dependency);
      }
    }
  }
  return new Set(incoming.keys());
}
