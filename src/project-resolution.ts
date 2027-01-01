// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import { guestCommonJs } from "./node/resolve/guest-commonjs.js";
import type { CompileOptions } from "./index.js";
import type { PackageFailure } from "./node/resolve/package-errors.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { SES_PACKAGE } from "./shared/contracts/ses-package.js";
import { type KeyedProjectGraph, keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
import { resolveCjsLoaderGraph, type PreviousImports } from "./node/commonjs/cjs-loader-graph.js";
import { isWasiCommand } from "./target-profile.js";

export interface ProjectResolutionOptions {
  /**
   * Directory for tsconfig.json and the guest root /, relative to the build working directory.
   * Must contain the entry after symlink resolution. Defaults to the entry directory
   * or the parent of the outermost node_modules for an installed entry.
   * This names files in the compiled graph and mounts no host directory.
   */
  projectRoot?: string;
  /** Project-relative CommonJS and ES module sources the guest may copy to new paths and require at runtime. */
  guestCommonJs?: readonly string[];
  /** Additional guest working directories for relative Worker filenames after process.chdir(). */
  workerDirectories?: readonly string[];
  /** Node's --preserve-symlinks. Supply the isolated loader's require.resolve with logical paths. */
  preserveSymlinks?: (id: string, parent: string, paths?: string[]) => string | null;
  /** Use the entry's logical name independently of dependency lookup. */
  preserveSymlinksMain?: boolean;
  /** Link a Node -e command from this source, using the entry path only as its CommonJS resolution base. */
  commonJsEval?: string;
  /** Explicit modules are main by default. Node's automatic TypeScript-aware eval loader uses a non-main job. */
  moduleEval?: string | { source: string; main: boolean };
  /**
   * Resolve a bare package request from its physical importer at link time.
   * Return an absolute file, null for a miss or a guest failure for a
   * CommonJS command. Thrown errors always stop the build.
   */
  packageMap?: (
    specifier: string,
    importer: string,
    edge: "require" | "import",
  ) => string | null | PackageFailure | { importError: string };
  /** The command selected --experimental-package-map. A build-time resolution hook alone is silent. */
  experimentalPackageMap?: boolean | "quiet";
  /** Directories to search for modules (default: ["node_modules"]) */
  modules?: string[];
  /** File extensions to try during resolution (default: [".ts", ".tsx", ".d.ts"]) */
  extensions?: string[];
  /**
   * Opt in to consumer-driven expansion of declaration-free barrel modules.
   *
   * When a module contains only imports and re-exports, named consumers only
   * pull the re-export providers for the names they request. Namespace
   * imports are narrowed only when every use is a static property read;
   * dynamic namespace uses and side-effect imports retain the complete
   * graph. This is intended for
   * source trees generated for bundlers (for example TypeScript's
   * `_namespaces/ts.ts`) where unused import/re-export targets and unreachable
   * declaration bodies are declared side-effect-free by the caller. Default
   * false preserves exact ESM module evaluation semantics and the historical
   * graph.
   */
  consumerDrivenBarrels?: boolean;
}

/** Keep an installed entry and its dependencies under their outermost node_modules for computed imports. */
export function projectGraphRoot(entry: string): string {
  const boundary = entry.indexOf(`${path.sep}node_modules${path.sep}`);
  return boundary < 0 ? path.dirname(entry) : entry.slice(0, boundary + 1);
}

/** Use the original project boundary even if key collisions moved the resolver's internal root. */
export function projectGuestFiles(
  root: string,
  keys: ReadonlyMap<string, string>,
  dependencies?: ReadonlyMap<string, string>,
): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const [file, key] of keys) {
    const guest = projectGuestFilename(root, file) ?? dependencies?.get(file);
    if (guest) paths[key] = guest;
  }
  return paths;
}

/** Only resolveAllImports narrows a barrel to what its consumer reads. */
function projectImports(
  entry: string,
  root: string,
  resolver: ModuleResolver,
  options?: CompileOptions,
  guestLoader?: ReturnType<typeof guestCommonJs>,
  imports?: ImportStore,
): KeyedProjectGraph {
  if (resolver.consumerDrivenBarrels) return keyedProjectGraph(resolveAllImports(entry, resolver), root, resolver);
  const source = options?.resolve?.moduleEval ?? options?.resolve?.commonJsEval;
  const text = typeof source === "object" ? source.source : source;
  const previous = imports?.read();
  const current: PreviousImports | undefined = imports ? new Map() : undefined;
  const graph = resolveCjsLoaderGraph(entry, root, resolver, {
    previous,
    current,
    exportsEntry: true,
    guestLoader,
    evalEntry: text === undefined ? undefined : { file: entry, text },
    hasSystem: isWasiCommand(options),
    privateFs: options?.privateFs,
    hasProcess: options?.platform === "node",
  });
  if (imports && current && !sameScan(previous, current)) imports.write(current);
  return graph;
}

/** Facts about module text only. Paths and package state are resolved on every build. */
export interface ImportStore {
  read(): PreviousImports | undefined;
  write(rows: PreviousImports): void;
}

// The loader returns the same row object only after it has compared the entire file text.
function sameScan(previous: PreviousImports | undefined, current: PreviousImports) {
  if (!previous || previous.size !== current.size) return false;
  for (const [file, row] of current) if (previous.get(file) !== row) return false;
  return true;
}

/** One watch session keeps the last import scan. No filesystem answer or syntax tree survives a build. */
export function watchResolver() {
  let previous: PreviousImports | undefined;
  const store: ImportStore = {
    read: () => previous,
    write: (current) => {
      previous = current;
    },
  };
  return (entry: string, options: CompileOptions | undefined) => resolveProject(entry, options, store);
}

/**
 * The files of a project, read from disk by following its imports; `failures` names those that are wrong. (#9350) CommonJS
 * files load as Node loads them.
 */
export function resolveProject(entryFile: string, requested: CompileOptions | undefined, imports?: ImportStore) {
  const logicalEntry = path.resolve(entryFile);

  // Auto-enable allowJs when entry file is .js/.mjs (#1107)
  const isJs = /\.[cm]?js$/.test(logicalEntry);
  const options = isJs && !requested?.allowJs ? { ...requested, allowJs: true } : requested;

  const externals = [...(options?.externals ?? []), SES_PACKAGE];
  const requestedRoot = options?.resolve?.projectRoot;
  const base = requestedRoot === undefined ? path.dirname(logicalEntry) : path.resolve(requestedRoot);
  const resolver = new ModuleResolver(base, { ...options, externals });
  const moduleEval = options?.resolve?.moduleEval !== undefined;
  const commonJsEval = options?.resolve?.commonJsEval !== undefined;
  const evaluation = moduleEval || commonJsEval;
  // A virtual entry has no realpath. Resolve its parent before checking the project boundary.
  const physicalEntry = evaluation
    ? path.join(resolver.canonicalize(path.dirname(logicalEntry)), path.basename(logicalEntry))
    : resolver.canonicalize(logicalEntry);
  const resolvedEntry =
    !evaluation && options?.resolve?.preserveSymlinksMain ? resolver.preserve(logicalEntry) : physicalEntry;
  const rootDir = requestedRoot === undefined ? projectGraphRoot(resolvedEntry) : resolver.canonicalize(base);
  let message: string | undefined;
  if (
    requestedRoot !== undefined &&
    (!projectGuestFilename(rootDir, physicalEntry) || !projectGuestFilename(rootDir, resolvedEntry))
  )
    message = "resolve.projectRoot must contain the entry file after resolving symlinks";
  else if (
    evaluation &&
    (!isWasiCommand(options) ||
      options?.platform !== "node" ||
      resolver.consumerDrivenBarrels ||
      (moduleEval && commonJsEval) ||
      !logicalEntry.endsWith(moduleEval ? ".mjs" : ".cjs") ||
      resolver.canonicalize(resolvedEntry) !== resolvedEntry)
  )
    message =
      "Expected one Node WASI eval source (resolve.commonJsEval with .cjs or resolve.moduleEval with .mjs) without symlinks or consumer-driven barrels";
  let guestLoader: ReturnType<typeof guestCommonJs> | undefined;
  const copies = options?.resolve?.guestCommonJs;
  if (!message && copies?.length) {
    if (!isWasiCommand(options) || resolver.consumerDrivenBarrels)
      message = "resolve.guestCommonJs needs a WASI command with CommonJS resolution";
    else
      try {
        guestLoader = guestCommonJs(rootDir, copies, !!options?.resolve?.preserveSymlinks);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
  }
  const { files, fileKeys, projectResolutions, dependencyFilenames }: KeyedProjectGraph = message
    ? { files: {}, fileKeys: new Map(), projectResolutions: {} }
    : projectImports(resolvedEntry, rootDir, resolver, options, guestLoader, imports);
  const entry = message ? "" : (fileKeys.get(resolvedEntry) ?? `./${path.relative(rootDir, resolvedEntry)}`);
  return {
    // Compiler workers need only the linked source and edges.
    options:
      options?.resolve?.packageMap || options?.resolve?.preserveSymlinks || evaluation
        ? {
            ...options,
            resolve: {
              ...options?.resolve,
              packageMap: undefined,
              experimentalPackageMap: undefined,
              preserveSymlinks: undefined,
              commonJsEval: undefined,
              moduleEval: undefined,
            },
          }
        : options,
    program: {
      files,
      entry,
      resolutions: projectResolutions,
      ...(evaluation && {
        evaluation: {
          module: moduleEval,
          main: typeof options?.resolve?.moduleEval === "object" ? options.resolve.moduleEval.main : moduleEval,
        },
      }),
      ...((options?.privateFs || (options?.platform === "node" && isWasiCommand(options))) && {
        guestFiles: projectGuestFiles(rootDir, fileKeys, dependencyFilenames),
      }),
    },
    failures: message
      ? [{ file: entryFile, line: 1, column: 1, severity: "error" as const, message }]
      : resolver.getDiagnostics(),
    fileKeys,
    resolvedEntry,
    rootDir,
  };
}

export type ResolvedProject = ReturnType<typeof resolveProject>;
