// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import type { CompileOptions } from "./index.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { SES_PACKAGE } from "./shared/contracts/ses-package.js";
import { type KeyedProjectGraph, keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
import { resolveCjsLoaderGraph } from "./resolve/cjs-loader-graph.js";
import { isWasiCommand } from "./target-profile.js";

export interface ProjectResolutionOptions {
  /**
   * Directory for tsconfig.json and the guest root /, relative to the build working directory.
   * Must contain the entry after symlink resolution. Defaults to the entry directory
   * or the parent of the outermost node_modules for an installed entry.
   * This names files in the compiled graph and mounts no host directory.
   */
  projectRoot?: string;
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
export function projectGuestFiles(root: string, keys: ReadonlyMap<string, string>): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const [file, key] of keys) {
    const guest = projectGuestFilename(root, file);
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
): KeyedProjectGraph {
  if (resolver.consumerDrivenBarrels) return keyedProjectGraph(resolveAllImports(entry, resolver), root, resolver);
  return resolveCjsLoaderGraph(entry, root, resolver, {
    exportsEntry: true,
    hasSystem: isWasiCommand(options),
    privateFs: options?.privateFs,
    hasProcess: options?.platform === "node",
  });
}

/** Follow imports from disk, reporting any resolution failures. */
export function resolveProject(entryFile: string, requested: CompileOptions | undefined) {
  const logicalEntry = path.resolve(entryFile);

  // Auto-enable allowJs when entry file is .js/.mjs (#1107)
  const isJs = /\.[cm]?js$/.test(logicalEntry);
  const options = isJs && !requested?.allowJs ? { ...requested, allowJs: true } : requested;

  const externals = [...(options?.externals ?? []), SES_PACKAGE];
  const requestedRoot = options?.resolve?.projectRoot;
  const base = requestedRoot === undefined ? path.dirname(logicalEntry) : path.resolve(requestedRoot);
  const resolver = new ModuleResolver(base, { ...options, externals });
  const resolvedEntry = resolver.canonicalize(logicalEntry);
  const rootDir = requestedRoot === undefined ? projectGraphRoot(resolvedEntry) : resolver.canonicalize(base);
  const invalidRoot = requestedRoot !== undefined && !projectGuestFilename(rootDir, resolvedEntry);
  const { files, fileKeys, projectResolutions }: KeyedProjectGraph = invalidRoot
    ? { files: {}, fileKeys: new Map(), projectResolutions: {} }
    : projectImports(resolvedEntry, rootDir, resolver, options);
  const message = "resolve.projectRoot must contain the entry file after resolving symlinks";
  const entry = invalidRoot ? "" : (fileKeys.get(resolvedEntry) ?? `./${path.relative(rootDir, resolvedEntry)}`);
  return {
    options,
    program: {
      files,
      entry,
      resolutions: projectResolutions,
      ...(options?.privateFs && { guestFiles: projectGuestFiles(rootDir, fileKeys) }),
    },
    failures: invalidRoot
      ? [{ file: entryFile, line: 1, column: 1, severity: "error" as const, message }]
      : resolver.getDiagnostics(),
    fileKeys,
    resolvedEntry,
    rootDir,
  };
}

export type ResolvedProject = ReturnType<typeof resolveProject>;
