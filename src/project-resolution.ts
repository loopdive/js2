// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import type { CompileOptions } from "./index.js";
import { usesIrPath } from "./ir-option/default-path.js";
import { SES_PACKAGE } from "./shared/contracts/ses-package.js";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "./resolve.js";
import { resolveCjsLoaderGraph } from "./resolve/cjs-loader-graph.js";
import { isWasiCommand } from "./target-profile.js";

/**
 * The files of a project, read from disk by following its imports; `failures` names those that are wrong. (#9350) For the
 * IR path CommonJS files load as Node loads them; the legacy compiler takes their `require` calls as imports.
 */
export function resolveProject(entryFile: string, requested: CompileOptions | undefined) {
  const logicalEntry = path.resolve(entryFile);

  // Auto-enable allowJs when entry file is .js/.mjs (#1107)
  const isJs = /\.[cm]?js$/.test(logicalEntry);
  const options = isJs && !requested?.allowJs ? { ...requested, allowJs: true } : requested;

  const onIrPath = usesIrPath(options);
  const externals = [...(options?.externals ?? []), SES_PACKAGE];
  const resolver = new ModuleResolver(path.dirname(logicalEntry), onIrPath ? { ...options, externals } : options);
  const resolvedEntry = resolver.canonicalize(logicalEntry);
  const rootDir = path.dirname(resolvedEntry);
  // Only `resolveAllImports` narrows a barrel to what its consumer reads.
  const loadsLikeNode = onIrPath && !resolver.consumerDrivenBarrels;
  const { files, fileKeys, projectResolutions } = loadsLikeNode
    ? resolveCjsLoaderGraph(resolvedEntry, rootDir, resolver, {
        exportsEntry: true,
        hasSystem: isWasiCommand(options),
        hasProcess: options?.platform === "node",
      })
    : keyedProjectGraph(resolveAllImports(resolvedEntry, resolver), rootDir, resolver);
  const entry = fileKeys.get(resolvedEntry) ?? `./${path.relative(rootDir, resolvedEntry)}`;
  return {
    options,
    program: { files, entry, resolutions: projectResolutions },
    failures: resolver.getDiagnostics(),
    fileKeys,
    resolvedEntry,
    rootDir,
  };
}

export type ResolvedProject = ReturnType<typeof resolveProject>;
