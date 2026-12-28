// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A resolved import graph as the multi-file compilers take it: files under virtual keys, and the edges between them.

import * as path from "path";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import type { ModuleResolver } from "../resolve.js";
import { virtualFilename } from "../shared/contracts/virtual-filename.js";

/** A private guest sees the original project boundary even if key collisions move the internal graph root. */
export function projectGuestFilename(root: string, file: string): string | undefined {
  return virtualFilename(path.relative(root, file).split(path.sep).join("/"));
}

/** A resolved import graph in the shape the multi-file compilers take (see `keyedProjectGraph`). */
export interface KeyedProjectGraph {
  /** Private names for already linked dependencies outside the project. */
  readonly dependencyFilenames?: ReadonlyMap<string, string>;
  /** Each file's source, keyed by its path from the virtual root (`./`-prefixed unless it starts with a dot). */
  readonly files: Record<string, string>;
  /** Canonical file path to its key in `files`. */
  readonly fileKeys: Map<string, string>;
  /** Importer key to specifier to target key, as the resolver found each import on disk. */
  readonly projectResolutions: ProjectModuleResolutions;
}

/**
 * (#9953) The virtual filesystem resolves .. at its root to the root itself.
 * If this would make distinct files share a key, place the whole graph
 * under a common ancestor. Leave ordinary projects' keys and maps alone.
 */
function virtualRoot(files: ReadonlyMap<string, string>, rootDir: string): string {
  const names = new Set<string>();
  let common = path.resolve(rootDir);
  for (const file of files.keys()) {
    const relative = path.relative(rootDir, file);
    names.add(normalizeMultiFileName(relative));
    if (!relative.startsWith(`..${path.sep}`)) continue;
    while (path.relative(common, file).startsWith(`..${path.sep}`)) common = path.dirname(common);
  }
  return names.size === files.size ? rootDir : common;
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
  const root = virtualRoot(allFiles, rootDir);
  const files: Record<string, string> = {};
  const fileKeys = new Map<string, string>();
  for (const [filePath, content] of allFiles) {
    const relPath = path.relative(root, filePath);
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
