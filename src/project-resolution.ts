// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import type { CompileOptions } from "./index.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { SES_PACKAGE } from "./shared/contracts/ses-package.js";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
import { resolveCjsLoaderGraph, type PreviousImports } from "./resolve/cjs-loader-graph.js";
import { isWasiCommand } from "./target-profile.js";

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

/** What the packages read of their own files is in the private filesystem, behind what the caller puts there. */
function withPackageData(
  options: CompileOptions | undefined,
  packageData: Readonly<Record<string, string>> = {},
): CompileOptions | undefined {
  const given = options?.privateFs;
  if (!given || Object.keys(packageData).length === 0) return options;
  return { ...options, privateFs: { ...packageData, ...(given === true ? {} : given) } };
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
  const resolver = new ModuleResolver(path.dirname(logicalEntry), { ...options, externals });
  const resolvedEntry = resolver.canonicalize(logicalEntry);
  const rootDir = projectGraphRoot(resolvedEntry);
  // Only `resolveAllImports` narrows a barrel to what its consumer reads.
  const loadsLikeNode = !resolver.consumerDrivenBarrels;
  const previous = loadsLikeNode && imports ? imports.read() : undefined;
  const current: PreviousImports | undefined = imports && loadsLikeNode ? new Map() : undefined;
  const { files, fileKeys, projectResolutions, dependencyFilenames, packageData } = loadsLikeNode
    ? resolveCjsLoaderGraph(resolvedEntry, rootDir, resolver, {
        previous,
        current,
        exportsEntry: true,
        hasSystem: isWasiCommand(options),
        privateFs: options?.privateFs,
        hasProcess: options?.platform === "node",
      })
    : keyedProjectGraph(resolveAllImports(resolvedEntry, resolver), rootDir, resolver);
  if (imports && current && !sameScan(previous, current)) imports.write(current);
  const entry = fileKeys.get(resolvedEntry) ?? `./${path.relative(rootDir, resolvedEntry)}`;
  return {
    options: withPackageData(options, packageData),
    program: {
      files,
      entry,
      resolutions: projectResolutions,
      ...(options?.privateFs && { guestFiles: projectGuestFiles(rootDir, fileKeys, dependencyFilenames) }),
    },
    failures: resolver.getDiagnostics(),
    fileKeys,
    resolvedEntry,
    rootDir,
  };
}

export type ResolvedProject = ReturnType<typeof resolveProject>;
