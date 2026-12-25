// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) Which modules of a program its `import()` calls may load (§13.3.10). A program holds every module it can load:
 * the host's HostLoadImportedModule knows the supplied sources and no others.
 *
 * A module that only `import()` reaches is `deferred`: startup does not run it, the first import of it does
 * (`import-call-lowering.ts`). A module the entry imports too has run by then, since an import evaluates in a job.
 */
import type { ImportPhase } from "../../shared/contracts/dynamic-import-helper.js";
import { type ImportCall, importPhase, isImportExpression } from "../../shared/import-calls.js";
import { moduleFile } from "../../shared/contracts/typed-module.js";
import { unsupportedUse } from "../../shared/contracts/unsupported-call.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { requestedType } from "../../shared/requested-module.js";
import { ts } from "../../ts-api.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { evaluationOrder } from "./module-evaluation-order.js";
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
}

/** The `import()` calls of one source in one phase. */
export interface ImportSites {
  /** The modules they answer the namespace of. */
  readonly targets: readonly ImportTarget[];
  /** The modules they may name and cannot load: (#9089) `foreignModules`, (#9323) or all in a phase before evaluation. */
  readonly unloadable: readonly ImportTarget[];
  /** Some call has a second argument. */
  readonly takeOptions: boolean;
}

export interface DynamicImports {
  /** The calls of each source that has some, by their phase. */
  readonly sitesOf: ReadonlyMap<ts.SourceFile, ReadonlyMap<ImportPhase, ImportSites>>;
  /** Each module an `import()` answers the namespace of or evaluates: its namespace object holds its state. */
  readonly importable: ReadonlySet<ts.SourceFile>;
  /** The modules startup does not run, which are those the entry does not request. */
  readonly deferred: ReadonlySet<ts.SourceFile>;
  /** The deferred modules an import of `module` evaluates, in order (§16.2.1.6.1.3.1), itself last. */
  evaluationOrder(module: ts.SourceFile): readonly ts.SourceFile[];
}

export const NO_DYNAMIC_IMPORTS: DynamicImports = Object.freeze({
  sitesOf: new Map(),
  importable: new Set<ts.SourceFile>(),
  deferred: new Set<ts.SourceFile>(),
  evaluationOrder: () => [],
});

/** The program an analysis reads: its literal dynamic-code sources are no modules. */
interface ProgramSources {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly entrySource: ts.SourceFile;
  readonly entrySourceGoal?: "script" | "module";
}

export function programDynamicImports({
  checker,
  sourceFiles,
  entrySource,
  entrySourceGoal,
}: ProgramSources): DynamicImports {
  const calls = new Map(sourceFiles.map((source) => [source, importCalls(source)]));
  if ([...calls.values()].every((held) => held.length === 0)) return NO_DYNAMIC_IMPORTS;
  const moduleOf = programModuleOf(checker, sourceFiles);
  const modules = sourceFiles.filter(
    (source) =>
      ts.isExternalModule(source) &&
      !isLibrarySource(source) &&
      !(source === entrySource && entrySourceGoal === "script"),
  );
  const evaluating = new Map([...calls].map(([source, held]) => [source, inPhase(held, "evaluation")]));
  const named = new Map(
    [...evaluating].map(([source, held]) => [source, namedModules(checker, source, held, modules, moduleOf)]),
  );
  const imported = new Set([...named.values()].flatMap((specifiers) => [...specifiers.keys()]));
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
        ? foreignModules(source, specifiers, modules, imported)
        : [];
      return { targets: targetsOf(specifiers), unloadable };
    });
    for (const phase of ["defer", "source"] as const)
      add(phase, (held) => ({
        targets: [],
        unloadable: targetsOf(spelledModules(checker, source, held, modules, moduleOf)),
      }));
    sitesOf.set(source, phases);
  }

  const requests = moduleRequests(checker);
  const requested = (source: ts.SourceFile): readonly ts.SourceFile[] =>
    source.statements.flatMap((statement) => importedModule(moduleOf, requests, statement) ?? []);
  const startup = new Set(evaluationOrder([entrySource], requested));
  const deferred = new Set(modules.filter((source) => !startup.has(source)));
  const importable = new Set(
    evaluationOrder(imported, requested).filter((source) => imported.has(source) || deferred.has(source)),
  );
  return {
    sitesOf,
    importable,
    deferred,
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

function importCalls(source: ts.SourceFile): readonly ImportCall[] {
  const calls: ImportCall[] = [];
  const visit = (node: ts.Node): void => {
    if (isImportCall(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/** Each module and the specifiers that name it in one source. */
type NamedModules = Map<ts.SourceFile, Set<string>>;

const inPhase = (calls: readonly ImportCall[], phase: ImportPhase): readonly ImportCall[] =>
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
  if (!specifier) return true;
  if (ts.isStringLiteralLike(specifier)) return false;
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
function namedModules(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  held: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
): NamedModules {
  const named: NamedModules = new Map();
  for (const {
    arguments: [specifier],
  } of held) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) continue;
    const target = moduleOf(specifier);
    const anyType = requestedType(specifier) === "other";
    const names = (module: ts.SourceFile): boolean =>
      module === target || (anyType && moduleFile(module.fileName) === moduleFile(target!.fileName));
    if (target) for (const module of modules.filter(names)) addName(named, module, specifier.text);
  }
  const directory = packageDirectory(source.fileName);
  if (held.some((call) => isComputed(checker, call)))
    for (const module of modules)
      if (directory === "" || packageDirectory(module.fileName) === directory)
        addName(named, module, spelledFrom(source, module));
  return named;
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

/** The directory of the installed package that holds `file`; empty for the program's own files. */
const packageDirectory = (file: string): string => /^.*\bnode_modules\/(?:@[^/]+\/)?[^/]+\//.exec(file)?.[0] ?? "";

/** How a specifier in the file `from` spells the file `to`: `./name` or `../name`. */
function relativeSpecifier(from: string, to: string): string {
  const base = from.split("/").slice(0, -1);
  const path = to.split("/");
  let shared = 0;
  while (shared < base.length && shared < path.length - 1 && base[shared] === path[shared]) shared++;
  const up = base.slice(shared).map(() => "..");
  return [...(up.length > 0 ? up : ["."]), ...path.slice(shared)].join("/");
}
