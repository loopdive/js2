// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";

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
 * (`export * as ns`), a module outside the program, a type (which TypeScript lets an ordinary import name), or a
 * declaration this resolution does not read.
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
   * Whether code of `module` can run before a module it imports has run: `module` lies on an import cycle, or a
   * module on one imports it, directly or not. Outside a cycle a module evaluates after every module it imports
   * (§16.2.1.5.3.1 InnerModuleEvaluation), but its functions exist from link time (§16.2.1.6.4
   * InitializeEnvironment), so a module on a cycle that runs before its own imports can call them. Any other caller
   * of them evaluates after `module`'s imports: to reach a function it imports `module`, or gets the function from
   * code that ran after `module`'s imports.
   */
  mayRunBeforeItsImports(module: ts.SourceFile): boolean;
  /**
   * `module`'s initializer runs before any other module's code that reads its bindings: it is on no import cycle and
   * no module on one imports it, directly or not, so its own prologue may create them. A module that imports no other
   * counts too, although one on a cycle may import it: this path evaluates it before every module that does (#8616).
   */
  initializesBeforeItsReaders(module: ts.SourceFile): boolean;
  /**
   * The modules for which `mayRunBeforeItsImports` holds, in the order `entry`'s evaluation runs them (§16.2.1.6.1.3.1
   * InnerModuleEvaluation: depth first, each after the modules it requests, in request order).
   */
  earlyModulesInRequestOrder(entry: ts.SourceFile): readonly ts.SourceFile[];
  /** Whether `module` imports itself, so that code of it may read its bindings under other names. */
  importsItself(module: ts.SourceFile): boolean;
}

export function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  try {
    return checker.getSymbolAtLocation(node);
  } catch {
    return undefined;
  }
}

/** `resolvedDependencies`: the import edges the driver resolved on disk, which the checker may not know. */
export function createModuleExports(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  resolvedDependencies?: ResolvedDependencies,
): ModuleExports {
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
  let graph: ImportGraph | undefined;
  const imports = (): ImportGraph => (graph ??= importGraph(sourceFiles, moduleOf, resolvedDependencies));
  let early: ReadonlySet<ts.SourceFile> | undefined;
  const importsOf = (module: ts.SourceFile): readonly ts.SourceFile[] => imports().get(module)!;
  const mayRunBeforeItsImports = (module: ts.SourceFile): boolean =>
    (early ??= modulesRunnableBeforeTheirImports(imports())).has(module);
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
    mayRunBeforeItsImports,
    initializesBeforeItsReaders: (module) =>
      ts.isExternalModule(module) &&
      (!mayRunBeforeItsImports(module) || importsOf(module).every((other) => other === module)),
    earlyModulesInRequestOrder(entry) {
      const visited = new Set<ts.SourceFile>();
      const order: ts.SourceFile[] = [];
      const evaluate = (module: ts.SourceFile): void => {
        if (visited.has(module)) return;
        visited.add(module);
        importsOf(module).forEach(evaluate);
        order.push(module);
      };
      evaluate(entry);
      return order.filter(mayRunBeforeItsImports);
    },
    importsItself: (module) => importsOf(module).includes(module),
  };
}

function importedName(binding: ts.ImportClause | ts.ImportSpecifier): string {
  return ts.isImportClause(binding) ? "default" : (binding.propertyName ?? binding.name).text;
}

type ResolvedDependencies = ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
/** The program modules each module imports or re-exports from, itself included. */
type ImportGraph = ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
type ModuleOf = (specifier: ts.Expression | undefined) => ts.SourceFile | undefined;

function importGraph(
  sourceFiles: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
  resolvedDependencies: ResolvedDependencies | undefined,
): ImportGraph {
  return new Map(
    sourceFiles.map((source) => {
      const imported = source.statements.map((statement) =>
        ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
          ? moduleOf(statement.moduleSpecifier)
          : undefined,
      );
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
    const local = localExport(checker, statement, name, resolveIn);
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
      return statement.exportClause.name.text === name ? "unmodelled" : "missing";
    const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
    if (!specifier) return "missing";
    if (statement.isTypeOnly || specifier.isTypeOnly) return "unmodelled";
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
  const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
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
