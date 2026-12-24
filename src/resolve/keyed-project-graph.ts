// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A resolved import graph as the multi-file compilers take it: files under virtual keys, and the edges between them.

import * as path from "path";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import type { ModuleResolver } from "../resolve.js";

/** A resolved import graph in the shape the multi-file compilers take (see `keyedProjectGraph`). */
export interface KeyedProjectGraph {
  /** Each file's source, keyed by its path from the root directory (`./`-prefixed unless it starts with a dot). */
  readonly files: Record<string, string>;
  /** Canonical file path to its key in `files`. */
  readonly fileKeys: Map<string, string>;
  /** Importer key to specifier to target key, as the resolver found each import on disk. */
  readonly projectResolutions: ProjectModuleResolutions;
}

/**
 * Key `resolveAllImports`' graph for the multi-file compilers, with the exact importer → specifier → target edges
 * found against the physical filesystem. The virtual checker cannot reconstruct bare-specifier or pnpm resolution
 * from flattened in-memory file names (#3654), so a compile of `files` needs `projectResolutions` too.
 */
export function keyedProjectGraph(
  allFiles: ReadonlyMap<string, string>,
  rootDir: string,
  resolver: Pick<ModuleResolver, "canonicalize" | "getResolvedImports">,
): KeyedProjectGraph {
  const files: Record<string, string> = {};
  const fileKeys = new Map<string, string>();
  for (const [filePath, content] of allFiles) {
    const relPath = path.relative(rootDir, filePath);
    const key = relPath.startsWith(".") ? relPath : `./${relPath}`;
    files[key] = content;
    fileKeys.set(resolver.canonicalize(filePath), key);
  }
  const projectResolutions: ProjectModuleResolutions = {};
  for (const filePath of allFiles.keys()) {
    const importerKey = fileKeys.get(resolver.canonicalize(filePath));
    if (!importerKey) continue;
    const resolutions: Record<string, string> = {};
    for (const [specifier, targetPath] of resolver.getResolvedImports(filePath)) {
      const targetKey = fileKeys.get(resolver.canonicalize(targetPath));
      if (targetKey) resolutions[specifier] = targetKey;
    }
    if (Object.keys(resolutions).length > 0) projectResolutions[importerKey] = resolutions;
  }
  return { files, fileKeys, projectResolutions };
}
