// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A resolved import graph as the multi-file compilers take it: files under virtual keys, and the edges between them.

import * as path from "path";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { invalidRequire } from "../node/commonjs/cjs-request-error.js";
import { getDefaultEnvironment } from "../env.js";
import type { ModuleResolver } from "../resolve.js";
import { virtualFilename } from "../shared/contracts/virtual-filename.js";

/** A guest sees the original project boundary even if key collisions move the internal graph root. */
export function projectGuestFilename(root: string, file: string): string | undefined {
  return virtualFilename(path.relative(root, file).split(path.sep).join("/"));
}

/** Command and private CommonJS graphs share one guest root. A lookup alone never loads its target. */
export function projectGuestPaths(
  rootDir: string,
  resolver: ModuleResolver,
  dependencies?: { reserve(filename: string): void },
  command = false,
) {
  let canonical: string | undefined;
  return (file: string, text?: string) => {
    // Avoid a realpath and a wrapper walk for entries without path reads. Escapes need the scoped check.
    if (text !== undefined && !/__filename|__dirname|resolve|\\u/.test(text)) return;
    const root = (canonical ??= resolver.canonicalize(rootDir));
    const filename = projectGuestFilename(root, file);
    if (!filename) return;
    const resolve = (name: string) => {
      if (command && invalidRequire(name)) return null;
      const relative = request(name);
      if (relative === undefined) return;
      if (!/^\.\.?\//.test(relative)) {
        if (!command || path.isAbsolute(relative) || relative.startsWith("\\")) return;
        if (getDefaultEnvironment().module?.isBuiltin(relative)) return relative;
        if (relative.startsWith("node:")) return;
      }
      // Check both the request and its destination after package and symlink resolution.
      const candidate = path.posix.join(path.posix.dirname(filename.slice(1)), relative);
      if (candidate === ".." || candidate.startsWith("../")) return;
      const target = resolver.lookupRequire(relative, file);
      if (target == null) return command ? target : undefined;
      const guest = projectGuestFilename(root, target);
      if (guest) dependencies?.reserve(guest);
      return guest;
    };
    // A computed absolute request names a guest file. Rebase without dropping
    // a trailing slash or terminal "..", both meaningful to the Node loader.
    const request = (name: string) => {
      if (!name.startsWith("/")) return name;
      if (!command || /[\\:\0]/.test(name)) return;
      const parent = path.posix.relative(path.posix.dirname(filename), "/");
      return (parent ? parent + "/" : "./") + name.replace(/^\/+/, "");
    };
    const search = (id: string, dirs: string[]) => {
      if (!command || /[\\:\0]/.test(id) || id.startsWith("/") || dirs.some((dir) => /[\\:\0]/.test(dir))) return;
      if (id.startsWith(".") && dirs.some((dir) => /^\.\.(\/|$)/.test(path.posix.join(dir.slice(1), id)))) return;
      const target = resolver.lookupRequire(
        id,
        file,
        dirs.map((dir) => path.join(root, path.posix.resolve("/", dir).slice(1))),
      );
      return target == null ? target : projectGuestFilename(root, target);
    };
    return { filename, resolve, command, request, search };
  };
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
