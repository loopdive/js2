// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) The modules an `import()` of a program may load (§13.3.10). The graph is closed when the program is compiled:
 * a specifier that names none of its modules rejects at run time.
 *
 * A literal specifier resolves as a static import's does. Any other is resolved at run time against the directory of the
 * importing module (`program/imported-path.ts`) and compared with the paths of the program's modules. A module that only
 * `import()` reaches is deferred: its module-init runs when the first import of it is performed (`module-evaluation.ts`),
 * and never at startup.
 */
import {
  buildBareSpecifierLookup,
  normalizeMultiFileName,
  resolveMultiFileModule,
  stripMultiFileExtension,
} from "../../checker/multi-file-paths.js";
import { forEachChild, ts } from "../../ts-api.js";
import { ownSources, programParts } from "../realm-library/program-parts.js";
import {
  importGraph,
  programModuleOf,
  reachable,
  type ModuleOf,
  type ResolvedDependencies,
} from "./module-export-resolution.js";
import { moduleRequests } from "./module-requests.js";

/** Why a module of the program loads nowhere: what its `import()` rejects with. */
export interface LoadError {
  /** A SyntaxError of its text or of a name it links, or the Error that a module it imports is not there. */
  readonly throws: "%Error%" | "%SyntaxError%";
  readonly message: string;
}

/**
 * A specifier an `import()` may name (a computed one's path, {@link modulePaths}), and what it loads: a file with the
 * Script goal can be loaded by none.
 */
export interface DynamicImportTarget {
  readonly specifier: string;
  readonly module: ts.SourceFile;
  /** Set where the module does not load: it is no source of the program. */
  readonly error?: LoadError;
}

/** The modules of the program that do not load, and what is wrong with each (`compiler/linked-program.ts`). */
export type UnlinkedModules = ReadonlyMap<ts.SourceFile, LoadError>;

const isLoadable = ({ module, error }: DynamicImportTarget): boolean =>
  error === undefined && ts.isExternalModule(module);

export interface DynamicImports {
  /** What each `import()` of the program may load: a literal specifier's one module, or none. */
  readonly targets: ReadonlyMap<ts.CallExpression, readonly DynamicImportTarget[]>;
  /** The modules some `import()` may load: each one's namespace is read as an object. */
  readonly loaded: ReadonlySet<ts.SourceFile>;
  /** The modules startup does not evaluate: only an `import()` reaches them, or nothing does. */
  readonly deferred: ReadonlySet<ts.SourceFile>;
  /** The modules with one guarded evaluation (`module-evaluation.ts`): `loaded`, all that those import, and `deferred`. */
  readonly evaluated: ReadonlySet<ts.SourceFile>;
  /** The other modules `module` imports, in the order it requests them (§16.2.1.6.1.3 step 11). */
  readonly requested: (module: ts.SourceFile) => readonly ts.SourceFile[];
}

export const NO_DYNAMIC_IMPORTS: DynamicImports = Object.freeze({
  targets: new Map(),
  loaded: new Set<ts.SourceFile>(),
  deferred: new Set<ts.SourceFile>(),
  evaluated: new Set<ts.SourceFile>(),
  requested: () => [],
});

export function isImportCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** Each `import()` of `source`. */
function importCalls(source: ts.SourceFile): readonly ts.CallExpression[] {
  if (!source.text.includes("import")) return [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (isImportCall(node)) calls.push(node);
    forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

const modulePath = (module: ts.SourceFile): string => `/${normalizeMultiFileName(module.fileName)}`;

/** The paths `module` is loaded by: with and without its extension. */
const modulePaths = (module: ts.SourceFile): readonly string[] => [
  modulePath(module),
  stripMultiFileExtension(modulePath(module)),
];

/** The directory a computed specifier of `importer` is resolved against, with the slash it ends with. */
export const importerDirectory = (importer: ts.SourceFile): string => modulePath(importer).replace(/[^/]*$/, "");

/** The module of `modules` a literal specifier names: the checker's, or for one that it knows as no module, by name. */
export function literalModuleOf(checker: ts.TypeChecker, modules: readonly ts.SourceFile[]): ModuleOf {
  const checked = programModuleOf(checker, modules);
  const byName = new Map(modules.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const bareNames = buildBareSpecifierLookup(byName);
  return (specifier) => {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return undefined;
    const named = resolveMultiFileModule(specifier.text, specifier.getSourceFile().fileName, byName, bareNames);
    return checked(specifier) ?? (named && byName.get(named.resolvedFileName));
  };
}

/** The program as its preparation is given it. */
interface DynamicImportProgram {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly entrySource: ts.SourceFile;
  readonly inventoryOptions?: {
    readonly resolvedDependencies?: ResolvedDependencies;
  };
  readonly unlinkedModules?: UnlinkedModules;
}

export function programDynamicImports({
  checker,
  sourceFiles,
  entrySource,
  inventoryOptions,
  unlinkedModules = new Map(),
}: DynamicImportProgram): DynamicImports {
  // (#8373) A realm library is no module of the program: startup runs it, and no `import()` names it.
  const own = ownSources(sourceFiles);
  const calls = own.flatMap(importCalls);
  if (calls.length === 0) return NO_DYNAMIC_IMPORTS;
  const modules = [...own, ...unlinkedModules.keys()];
  const moduleOf = literalModuleOf(checker, modules);
  const targetsByPath = new Map<string, DynamicImportTarget>();
  for (const module of modules)
    for (const specifier of modulePaths(module))
      if (!targetsByPath.has(specifier))
        targetsByPath.set(specifier, { specifier, module, error: unlinkedModules.get(module) });
  const targetsOf = (call: ts.CallExpression): readonly DynamicImportTarget[] => {
    const specifier = call.arguments[0];
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const module = moduleOf(specifier);
      return module ? [{ specifier: specifier.text, module, error: unlinkedModules.get(module) }] : [];
    }
    return [...targetsByPath.values()];
  };
  const targets = new Map(calls.map((call) => [call, targetsOf(call)]));
  const loaded = new Set(
    [...targets.values()]
      .flat()
      .filter(isLoadable)
      .map((row) => row.module),
  );
  const imports = importGraph(own, moduleOf, moduleRequests(checker), inventoryOptions?.resolvedDependencies);
  const eager = reachable(imports, [entrySource]);
  const deferred = new Set(own.filter((module) => ts.isExternalModule(module) && !eager.has(module)));
  return {
    targets,
    loaded,
    evaluated: reachable(imports, [...loaded, ...deferred]),
    deferred,
    requested: (module) => [...new Set(imports.get(module))].filter((other) => other !== module),
  };
}

/**
 * The sources whose bindings' value homes are decided together: the modules, an entry with the Module goal among them; a
 * Script entry is on its own, since its scope is the realm's. So is each realm library.
 */
export function valueHomeGroups(
  startupSources: readonly ts.SourceFile[],
  { deferred }: DynamicImports,
): readonly (readonly ts.SourceFile[])[] {
  const [own, ...libraries] = programParts(startupSources);
  if (deferred.size === 0) return [own, ...libraries];
  const groups = own.every(ts.isExternalModule) ? [[...own, ...deferred]] : [own, [...deferred]];
  return [...groups, ...libraries];
}
