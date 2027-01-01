// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/lib/sources.mjs — the compiler's sources as the size gates see them (#10761): one definition of what a
// source is, of the whole tree, and of what a change-set did to it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { baseBlob, changedPaths, issueFilesAmong } from "./change-scope.mjs";
import { COMPILER_PATHS, isInSources, sourceFolders } from "./workspace-packages.mjs";

/**
 * A compiler source: TypeScript in `src/` or in the `src/` of a package (#10820), declaration files left out. Paths
 * are repo-relative with `/`.
 */
export const isSource = (path) => isInSources(path) && path.endsWith(".ts") && !path.endsWith(".d.ts");

/** Every source of the tree, sorted. */
export function listSources(repoRoot) {
  return sourceFolders(repoRoot)
    .flatMap((folder) =>
      readdirSync(join(repoRoot, folder), { recursive: true }).map((name) => `${folder}/${name.split(sep).join("/")}`),
    )
    .filter(isSource)
    .sort();
}

/**
 * A change-set as a size gate judges it, from one diff against `base`: the sources it touches, sorted, each with its
 * text at `base` and in the working tree, and its own issue files, whose frontmatter carries the grants. A text is
 * undefined on the side where the file does not exist. Undefined when the diff cannot be computed.
 *
 * @returns {{
 *   sources: { path: string, before: string | undefined, after: string | undefined }[],
 *   issueFiles: { path: string, text: string }[],
 * } | undefined}
 */
export function readChangeSet(repoRoot, base) {
  const changed = changedPaths(repoRoot, base, ...COMPILER_PATHS, "plan/issues");
  if (!changed) return undefined;
  const sources = [...changed]
    .filter(isSource)
    .sort()
    .map((path) => {
      const file = join(repoRoot, path);
      return {
        path,
        before: baseBlob(repoRoot, base, path),
        after: existsSync(file) ? readFileSync(file, "utf-8") : undefined,
      };
    });
  return { sources, issueFiles: issueFilesAmong(repoRoot, changed) };
}
