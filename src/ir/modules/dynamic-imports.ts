// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) Which modules of a program its `import()` calls may load (§13.3.10). A program holds every module it can load:
 * the host's HostLoadImportedModule knows the supplied sources and no others.
 *
 * A module that only `import()` reaches is `deferred`: startup does not run it, the first import of it does
 * (`import-call-lowering.ts`). A module the entry imports too has run by then, since an import evaluates in a job.
 *
 * (#9209) Where a module awaits that another one imports, or (#9336) the program defers one, the graph has an order that only
 * the run time knows: every module but the entry is then `deferred`, and the entry starts them
 * (`async-module-evaluation.ts`).
 */
import { deferredNamespaceName, isDeferredModulesFile } from "../../shared/contracts/deferred-modules.js";
import type { ImportPhase } from "../../shared/contracts/dynamic-import-helper.js";
import {
  type ImportCall,
  importExpressions,
  importPhase,
  isImportExpression,
  literalSpecifier,
} from "../../shared/import-calls.js";
import { providedSpecifier, SOURCE_BINDING } from "../../shared/contracts/module-source.js";
import { answersType, moduleFile } from "../../shared/contracts/typed-module.js";
import { unsupportedUse } from "../../shared/contracts/unsupported-call.js";
import { isValueBridgeFile } from "../../shared/contracts/value-bridge-abi.js";
import { relativeSpecifier } from "../../shared/contracts/relative-specifier.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { packageDirectory } from "../../shared/package-directory.js";
import { requestedType } from "../../shared/requested-module.js";
import { ts } from "../../ts-api.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { type AsyncModuleGraph, asyncModuleGraph, evaluatedRequests, type GraphRequest } from "./async-module-graph.js";
import { evaluationOrder } from "../../shared/evaluation-order.js";
import { isMadeAtLoad } from "./module-evaluation-order.js";
import { importedModule, type ModuleOf, programModuleOf } from "./module-export-resolution.js";
import { moduleRequests } from "../../shared/module-requests.js";

/** (#9094) What `node` stands for, if it is the call a rewrite writes for something the compiler does not give. */
export function unsupportedUseAt(node: ts.Node): string | undefined {
  const specifier = isImportExpression(node) ? node.arguments[0] : undefined;
  return specifier && ts.isStringLiteral(specifier) ? unsupportedUse(specifier.text) : undefined;
}

/** Whether `node` is an import, so not such a call. */
export const isImportCall = (node: ts.Node): node is ImportCall =>
  isImportExpression(node) && unsupportedUseAt(node) === undefined;

/** A module and each specifier that names it in the source that holds the `import()`. */
export interface ImportTarget {
  readonly module: ts.SourceFile;
  readonly specifiers: readonly string[];
  readonly sourceBinding?: ts.VariableDeclaration;
}

/** The `import()` calls of one source in one phase. */
export interface ImportSites {
  /** The modules they answer the namespace of. */
  readonly targets: readonly ImportTarget[];
  /** The modules they may name and cannot load: (#9089) `foreignModules`, or a module without a source provider. */
  readonly unloadable: readonly ImportTarget[];
  /** Some call has a second argument. */
  readonly takeOptions: boolean;
}

export interface DynamicImports {
  /** The calls of each source that has some, by their phase. */
  readonly sitesOf: ReadonlyMap<ts.SourceFile, ReadonlyMap<ImportPhase, ImportSites>>;
  /** (#9336) The module each `import.evaluate()` runs. */
  readonly evaluated: ReadonlyMap<ImportCall, ts.SourceFile>;
  /** (#9336) `deferred-modules.ts`'s module. */
  readonly evaluator?: ts.SourceFile;
  /** The variable of it that holds each deferred namespace object. */
  readonly deferredNamespaces: ReadonlyMap<ts.SourceFile, ts.VariableDeclaration>;
  /** Each module an `import()` answers the namespace of or evaluates: its namespace object holds its state. */
  readonly importable: ReadonlySet<ts.SourceFile>;
  /** The modules startup does not run, which are those the entry does not request, or without an order all but it. */
  readonly deferred: ReadonlySet<ts.SourceFile>;
  /** (#9209) The evaluation of all modules, where only the run time knows its order. */
  readonly asyncGraph?: AsyncModuleGraph<ts.SourceFile>;
  /** The deferred modules an import of `module` evaluates, in order (§16.2.1.6.1.3.1), itself last. */
  evaluationOrder(module: ts.SourceFile): readonly ts.SourceFile[];
}

export const NO_DYNAMIC_IMPORTS: DynamicImports = Object.freeze({
  sitesOf: new Map(),
  evaluated: new Map(),
  deferredNamespaces: new Map(),
  importable: new Set<ts.SourceFile>(),
  deferred: new Set<ts.SourceFile>(),
  evaluationOrder: () => [],
});

/** The program an analysis reads: its literal dynamic-code sources are no modules. */
export interface ProgramSources {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly entrySource: ts.SourceFile;
  readonly entrySourceGoal?: "script" | "module";
  /** (#8894) The sources that only an `import()` may load. Startup does not run them. */
  readonly importableModules?: readonly ts.SourceFile[];
}

export function programDynamicImports({
  checker,
  sourceFiles,
  entrySource,
  entrySourceGoal,
  importableModules = [],
}: ProgramSources): DynamicImports {
  const calls = new Map(sourceFiles.map((source) => [source, importCalls(source)]));
  const modules = sourceFiles.filter(
    (source) =>
      ts.isExternalModule(source) &&
      !isLibrarySource(source) &&
      !(source === entrySource && entrySourceGoal === "script"),
  );
  const nameable = modules.filter(({ fileName }) => !isValueBridgeFile(fileName));
  const evaluator = sourceFiles.find(({ fileName }) => isDeferredModulesFile(fileName));
  const ordersAtRunTime =
    evaluator !== undefined || modules.some((source) => source !== entrySource && suspendsAtAwait(source));
  const mayDefer = importableModules.length > 0 || [...calls.values()].some((held) => held.length > 0);
  if (!ordersAtRunTime && !mayDefer) return NO_DYNAMIC_IMPORTS;
  const moduleOf = programModuleOf(checker, sourceFiles);
  const evaluating = new Map([...calls].map(([source, held]) => [source, inPhase(held, "evaluation")]));
  const named = new Map(
    [...evaluating].map(([source, held]) => [source, namedModules(checker, source, held, nameable, moduleOf)]),
  );
  const evaluated = new Map(evaluator && evaluatedModules(evaluator, calls.get(evaluator)!, modules));
  const deferredNamespaces = new Map(
    evaluator &&
      [...evaluated.values()].flatMap((module, index) => {
        const variable = exportedVariable(evaluator, deferredNamespaceName(index));
        return variable ? [[module, variable] as const] : [];
      }),
  );
  const imported = new Set([
    ...[...named.values()].flatMap((specifiers) => [...specifiers.keys()]),
    ...evaluated.values(),
    ...(evaluator ? [evaluator] : []),
  ]);
  const sitesOf = new Map<ts.SourceFile, Map<ImportPhase, ImportSites>>();
  for (const [source, all] of calls) {
    if (all.length === 0) continue;
    const phases = new Map<ImportPhase, ImportSites>();
    const add = (phase: ImportPhase, find: (held: readonly ImportCall[]) => Omit<ImportSites, "takeOptions">): void => {
      const held = inPhase(all, phase);
      if (held.length === 0) return;
      phases.set(phase, { ...find(held), takeOptions: held.some(({ arguments: { length } }) => length > 1) });
    };
    add("evaluation", (held) => {
      const specifiers = named.get(source)!;
      const unloadable = held.some((call) => isComputed(checker, call))
        ? foreignModules(source, specifiers, nameable, imported)
        : [];
      return { targets: targetsOf(specifiers), unloadable };
    });
    add("defer", (held) => {
      const named = targetsOf(spelledModules(checker, source, held, nameable, moduleOf));
      const holds = ({ module }: ImportTarget): boolean => deferredNamespaces.has(module);
      return { targets: named.filter(holds), unloadable: named.filter((target) => !holds(target)) };
    });
    add("source", (held) => {
      const targets: ImportTarget[] = [];
      const unloadable = spelledModules(checker, source, held, nameable, moduleOf);
      for (const module of nameable) {
        const name = providedSpecifier(module.fileName);
        if (!name) continue;
        const sourceBinding = exportedVariable(module, SOURCE_BINDING);
        if (!sourceBinding) continue;
        targets.push({ module, specifiers: [name], sourceBinding });
        imported.add(module);
        unloadable.delete(module);
      }
      return { targets, unloadable: targetsOf(unloadable) };
    });
    sitesOf.set(source, phases);
  }

  // A module that `import defer` names runs at the first use of its namespace, whatever it is.
  const usedLater = new Set(evaluated.values());
  const atLoad = new Set(modules.filter((module) => isMadeAtLoad(module) && !usedLater.has(module)));
  const requests = moduleRequests(checker);
  const deferredByName = new Map(
    [...evaluated.values()].map((module, index) => [deferredNamespaceName(index), module]),
  );
  const requestsOf = (source: ts.SourceFile): readonly GraphRequest<ts.SourceFile>[] =>
    source.statements.flatMap((statement) => {
      const module = importedModule(moduleOf, requests, statement);
      if (!module || atLoad.has(module)) return [];
      const deferred = module === evaluator ? importedNames(statement).map((name) => deferredByName.get(name)!) : [];
      return [{ module, deferred: false }, ...deferred.map((other) => ({ module: other, deferred: true }))];
    });
  const requested = (source: ts.SourceFile): readonly ts.SourceFile[] =>
    evaluatedRequests(source, requestsOf, suspendsAtAwait);
  const roots = new Set([...modules.filter((source) => source === entrySource), ...imported]);
  const asyncGraph = ordersAtRunTime
    ? asyncModuleGraph(
        [...roots].filter((root) => !atLoad.has(root)),
        requestsOf,
        suspendsAtAwait,
      )
    : undefined;
  const startup = new Set([
    ...atLoad,
    ...(ordersAtRunTime ? [entrySource] : evaluationOrder([entrySource], requested)),
  ]);
  const deferred = new Set(modules.filter((source) => !startup.has(source)));
  const importable = new Set(
    evaluationOrder(roots, requested).filter((source) => imported.has(source) || deferred.has(source)),
  );
  return {
    sitesOf,
    evaluated,
    evaluator,
    deferredNamespaces,
    importable,
    deferred,
    ...(asyncGraph && { asyncGraph }),
    evaluationOrder: (module) => evaluationOrder([module], requested).filter((source) => deferred.has(source)),
  };
}

/**
 * The program's own `startup` sources and its deferred modules by who can name each other's bindings: a module graph is
 * one part, and the modules a Script imports are one beside it.
 */
export function importingParts(
  startup: readonly ts.SourceFile[],
  { deferred }: DynamicImports,
): readonly (readonly ts.SourceFile[])[] {
  if (deferred.size === 0) return [startup];
  return startup.every(ts.isExternalModule) ? [[...startup, ...deferred]] : [startup, [...deferred]];
}

export const importCalls = (source: ts.SourceFile): readonly ImportCall[] =>
  importExpressions(source).filter(isImportCall);

/** Each module and the specifiers that name it in one source. */
type NamedModules = Map<ts.SourceFile, Set<string>>;

/** The module each `import.evaluate()` names by its path from `source`. TypeScript resolves none of those specifiers. */
function evaluatedModules(
  source: ts.SourceFile,
  calls: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
): readonly (readonly [ImportCall, ts.SourceFile])[] {
  const byPath = new Map(modules.map((module) => [relativeSpecifier(source.fileName, module.fileName), module]));
  return inPhase(calls, "evaluate").map((call) => [
    call,
    byPath.get((call.arguments[0] as ts.StringLiteralLike).text)!,
  ]);
}

/** The names that an import statement takes from its module. */
const importedNames = (statement: ts.Statement): readonly string[] => {
  const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
  return bindings && ts.isNamedImports(bindings)
    ? bindings.elements.map(({ propertyName, name }) => (propertyName ?? name).text)
    : [];
};

/** The variable `name` that a statement of `source` exports. */
const exportedVariable = (source: ts.SourceFile, name: string): ts.VariableDeclaration | undefined =>
  source.statements
    .filter(ts.isVariableStatement)
    .filter((statement) => statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
    .flatMap(({ declarationList }) => declarationList.declarations)
    .find((variable) => ts.isIdentifier(variable.name) && variable.name.text === name);

/** The modules whose namespace object `call` may answer, and those it evaluates for it. */
export function loadedModules(call: ImportCall, imports: DynamicImports): readonly ts.SourceFile[] {
  const phase = importPhase(call);
  const modules =
    phase === "evaluate"
      ? [imports.evaluated.get(call)!]
      : imports.sitesOf
          .get(call.getSourceFile())!
          .get(phase)!
          .targets.map(({ module }) => module);
  return modules.flatMap((module) => [module, ...imports.evaluationOrder(module)]);
}

export const inPhase = (calls: readonly ImportCall[], phase: ImportPhase): readonly ImportCall[] =>
  calls.filter((call) => importPhase(call) === phase);

const targetsOf = (named: NamedModules): readonly ImportTarget[] =>
  [...named].map(([module, names]) => ({ module, specifiers: [...names] }));

/** The string of the `const` that `expression` reads, if its initializer spells it. */
function constantText(checker: ts.TypeChecker, expression: ts.Expression): string | undefined {
  const declaration = ts.isIdentifier(expression) && checker.getSymbolAtLocation(expression)?.valueDeclaration;
  return declaration &&
    ts.isVariableDeclaration(declaration) &&
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0 &&
    declaration.initializer
    ? constantStringValue(declaration.initializer)
    : undefined;
}

/** Any path: a relative one, or a URL of a file. Every other text names a package or a module of a host. */
const NAMES_FILE = /^(?:\.{0,2}\/|file:)/;

/**
 * Whether the specifier may name any module of the program: it is computed, and not a constant that names a package or
 * a host's module (`const workers = "cloudflare:workers"`), which nobody has linked.
 */
const isComputed = (checker: ts.TypeChecker, { arguments: [specifier] }: ImportCall): boolean => {
  // An absent specifier is an early error and cannot request a module.
  if (!specifier || ts.isStringLiteralLike(specifier)) return false;
  const text = constantStringValue(specifier, (expression) => constantText(checker, expression));
  return text === undefined || NAMES_FILE.test(text);
};

function addName(named: NamedModules, module: ts.SourceFile, specifier: string): void {
  named.set(module, (named.get(module) ?? new Set()).add(specifier));
}

/**
 * The modules `held`, the import calls of `source`, name; every module where a specifier is computed, and its file under
 * every type where the attributes are. (#9089) In an installed package, a computed one names the package's modules here:
 * it is the package's own file, or the URL of a file the user names.
 */
export function namedModules(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  held: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
): NamedModules {
  const named: NamedModules = new Map();
  for (const specifier of held.map(literalSpecifier)) {
    if (!specifier) continue;
    const type = requestedType(specifier);
    const anyType = type === "other";
    // TypeScript resolves the specifier of no `import.defer()` in a `with` body.
    const spelled = (module: ts.SourceFile): boolean =>
      spelledFrom(source, module) === specifier.text && (anyType || answersType(module.fileName, type));
    const target = moduleOf(specifier) ?? modules.find(spelled);
    const names = (module: ts.SourceFile): boolean =>
      module === target || (anyType && moduleFile(module.fileName) === moduleFile(target!.fileName));
    if (target) for (const module of modules.filter(names)) addName(named, module, specifier.text);
  }
  for (const module of computedModules(checker, source, held, modules))
    addName(named, module, spelledFrom(source, module));
  return named;
}

/** Those of `modules` that a computed specifier of `held`, the calls of `source`, may name: for a package, only its own. */
export function computedModules(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  held: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
): readonly ts.SourceFile[] {
  if (!held.some((call) => isComputed(checker, call))) return [];
  const directory = packageDirectory(source.fileName);
  return directory === "" ? modules : modules.filter(({ fileName }) => packageDirectory(fileName) === directory);
}

/**
 * (#9089) The other modules a computed specifier of `source`, a file of a package, may name. Those of `imported`, which
 * have a namespace for another `import()`, join `named`. The rest cannot be loaded: to prepare the exports of every
 * package for the call would refuse the program where one has no value.
 */
function foreignModules(
  source: ts.SourceFile,
  named: NamedModules,
  modules: readonly ts.SourceFile[],
  imported: ReadonlySet<ts.SourceFile>,
): readonly ImportTarget[] {
  for (const module of imported) addName(named, module, spelledFrom(source, module));
  return modules
    .filter((module) => !imported.has(module))
    .map((module) => ({ module, specifiers: [spelledFrom(source, module)] }));
}

/**
 * (#9323) Every module by its path from `source`, and as a literal of `held` names it. TypeScript resolves the specifier
 * of no `import.source()`, so its module is found by the path.
 */
function spelledModules(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  held: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
): NamedModules {
  const named = namedModules(checker, source, held, modules, moduleOf);
  for (const module of modules) addName(named, module, spelledFrom(source, module));
  return named;
}

const spelledFrom = (source: ts.SourceFile, module: ts.SourceFile): string =>
  relativeSpecifier(source.fileName, moduleFile(module.fileName));
