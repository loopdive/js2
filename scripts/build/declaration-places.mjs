// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/build/declaration-places.mjs — where the declarations of the compiler's source folders stand in the
// published package (#10820).
//
// The published package is one bundle, and the packages of this repository are not published beside it. So a
// declaration cannot name one of them: `@loopdive/js2-frontend-c/module.js` would lead nowhere for a user of the
// bundle. Each source folder's declarations get a place of their own below `dist/`, the folder's own name `src` left
// out: `src/x.ts` stands at `x.d.ts` as before, `packages/p/src/x.ts` at `packages/p/x.d.ts`. A module is then named
// by the path between the two places, whether its source names a package or writes a path.

import { posix } from "node:path";
import ts from "typescript";
import { pathOfModule, sourceFolders, workspacePackages } from "../lib/workspace-packages.mjs";

/**
 * @param {string} repoRoot
 * @returns {{ placeOf(path: string): string | undefined, textOf(path: string, text: string): string }}
 *   Both take a file by its path below the repository, with `/`.
 */
export function declarationPlaces(repoRoot) {
  const folders = sourceFolders(repoRoot);
  const packages = workspacePackages(repoRoot);
  /** The path below `dist/`; undefined for a file outside the source folders. */
  const placeOf = (path) => {
    const folder = folders.find((each) => path.startsWith(`${each}/`));
    return folder && posix.join(posix.dirname(folder), path.slice(folder.length + 1));
  };
  /** How the declaration of `path` names the module that its source wrote as `written`. */
  const nameOf = (path, written) => {
    const module = written.startsWith(".") ? posix.join(posix.dirname(path), written) : pathOfModule(packages, written);
    const place = module && placeOf(module);
    if (!place) return written;
    const name = posix.relative(posix.dirname(placeOf(path)), place);
    return name.startsWith(".") ? name : `./${name}`;
  };
  return {
    placeOf,
    /** A declaration's text with every module of the source folders named by its place. */
    textOf(path, text) {
      let next = text;
      // `pos` is at the opening quote; the name's own text follows it.
      for (const { fileName, pos } of ts.preProcessFile(text, true, true).importedFiles.reverse()) {
        next = next.slice(0, pos + 1) + nameOf(path, fileName) + next.slice(pos + 1 + fileName.length);
      }
      return next;
    },
  };
}
