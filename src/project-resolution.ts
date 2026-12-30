// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import type { CompileOptions } from "./index.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { SES_PACKAGE } from "./shared/contracts/ses-package.js";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
import { resolveCjsLoaderGraph } from "./resolve/cjs-loader-graph.js";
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

/**
 * The files of a project, read from disk by following its imports; `failures` names those that are wrong. (#9350) CommonJS
 * files load as Node loads them.
 */
export function resolveProject(entryFile: string, requested: CompileOptions | undefined) {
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
  const entries = options?.resolve?.dynamicEntries;
  const rejected = new Set<string>();
  if (entries?.length && !loadsLikeNode) rejected.add("dynamicEntries cannot be combined with consumerDrivenBarrels");
  const { files, fileKeys, projectResolutions, dependencyFilenames } = loadsLikeNode
    ? resolveCjsLoaderGraph(resolvedEntry, rootDir, resolver, {
        exportsEntry: true,
        dynamic: entries?.length ? { entries, reject: (message) => rejected.add(message) } : undefined,
        hasSystem: isWasiCommand(options),
        privateFs: options?.privateFs,
        hasProcess: options?.platform === "node",
      })
    : keyedProjectGraph(resolveAllImports(resolvedEntry, resolver), rootDir, resolver);
  const entry = fileKeys.get(resolvedEntry) ?? `./${path.relative(rootDir, resolvedEntry)}`;
  return {
    options,
    program: {
      files,
      entry,
      resolutions: projectResolutions,
      ...(options?.privateFs && { guestFiles: projectGuestFiles(rootDir, fileKeys, dependencyFilenames) }),
    },
    failures: [
      ...resolver.getDiagnostics(),
      ...Array.from(rejected, (message) => ({
        message,
        file: logicalEntry,
        line: 1,
        column: 1,
        severity: "error" as const,
      })),
    ],
    fileKeys,
    resolvedEntry,
    rootDir,
  };
}

export type ResolvedProject = ReturnType<typeof resolveProject>;
