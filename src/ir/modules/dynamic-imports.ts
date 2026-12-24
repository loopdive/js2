// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) Which modules of a program its `import()` calls may load (§13.3.10). A program holds every module it can load:
 * the host's HostLoadImportedModule knows the supplied sources and no others.
 *
 * A module that only `import()` reaches is `deferred`: startup does not run it, the first import of it does
 * (`import-call-lowering.ts`). A module the entry imports too has run by then, since an import evaluates in a job.
 */
import { moduleFile } from "../../shared/contracts/typed-module.js";
import { requestedType } from "../../shared/requested-module.js";
import { ts } from "../../ts-api.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { evaluationOrder } from "./module-evaluation-order.js";
import { importedModule, type ModuleOf, programModuleOf } from "./module-export-resolution.js";
import { moduleRequests } from "./module-requests.js";

export type ImportCall = ts.CallExpression & { readonly expression: ts.ImportExpression };

export const isImportCall = (node: ts.Node): node is ImportCall =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

/** A module and each specifier that names it in the source that holds the `import()`. */
export interface ImportTarget {
  readonly module: ts.SourceFile;
  readonly specifiers: readonly string[];
}

/** The `import()` calls of one source. */
export interface ImportSites {
  readonly targets: readonly ImportTarget[];
  /** (#9089) The modules a computed specifier may name and cannot load (`importSites`). */
  readonly unloadable: readonly ImportTarget[];
  /** Some call has a second argument. */
  readonly takeOptions: boolean;
}

export interface DynamicImports {
  /** The calls of each source that has some. */
  readonly sitesOf: ReadonlyMap<ts.SourceFile, ImportSites>;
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
  const literal = new Set([...calls.values()].flat().flatMap((call) => literalTarget(call, moduleOf) ?? []));
  const sitesOf = new Map<ts.SourceFile, ImportSites>();
  for (const [source, held] of calls)
    if (held.length > 0)
      sitesOf.set(source, {
        ...importSites(source, held, modules, moduleOf, literal),
        takeOptions: held.some(({ arguments: { length } }) => length > 1),
      });

  const requests = moduleRequests(checker);
  const requested = (source: ts.SourceFile): readonly ts.SourceFile[] =>
    source.statements.flatMap((statement) => importedModule(moduleOf, requests, statement) ?? []);
  const imported = new Set([...sitesOf.values()].flatMap(({ targets }) => targets.map(({ module }) => module)));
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

/** The module that `call` names by a literal specifier, if the program holds it. */
function literalTarget({ arguments: [specifier] }: ImportCall, moduleOf: ModuleOf): ts.SourceFile | undefined {
  return specifier && ts.isStringLiteralLike(specifier) ? moduleOf(specifier) : undefined;
}

/**
 * The modules `held`, the import calls of `source`, name; every module where a specifier is computed, and its file under
 * every type where the attributes are.
 *
 * (#9089) In an installed package a computed specifier is the package's own file, or the URL of a file the user names. It
 * loads the package's modules and those an `import()` of the program names by a literal (`literal`), which have their
 * namespace anyway. For the others the exports of every package would be prepared, and one without a value refuses the
 * program: they are `unloadable`.
 */
function importSites(
  source: ts.SourceFile,
  held: readonly ImportCall[],
  modules: readonly ts.SourceFile[],
  moduleOf: ModuleOf,
  literal: ReadonlySet<ts.SourceFile>,
): Pick<ImportSites, "targets" | "unloadable"> {
  const specifiers = new Map<ts.SourceFile, Set<string>>();
  const add = (module: ts.SourceFile, specifier: string) =>
    void specifiers.set(module, (specifiers.get(module) ?? new Set()).add(specifier));
  const unloadable: ImportTarget[] = [];
  let computed = false;
  for (const call of held) {
    const [specifier] = call.arguments;
    if (!specifier || !ts.isStringLiteralLike(specifier)) computed = true;
    else {
      const named = literalTarget(call, moduleOf);
      const anyType = requestedType(specifier) === "other";
      const names = (module: ts.SourceFile): boolean =>
        module === named || (anyType && moduleFile(module.fileName) === moduleFile(named!.fileName));
      if (named) for (const module of modules.filter(names)) add(module, specifier.text);
    }
  }
  if (computed) {
    const directory = packageDirectory(source.fileName);
    for (const module of modules) {
      const spelled = relativeSpecifier(source.fileName, moduleFile(module.fileName));
      if (directory === "" || literal.has(module) || packageDirectory(module.fileName) === directory)
        add(module, spelled);
      else unloadable.push({ module, specifiers: [spelled] });
    }
  }
  return { targets: [...specifiers].map(([module, names]) => ({ module, specifiers: [...names] })), unloadable };
}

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
