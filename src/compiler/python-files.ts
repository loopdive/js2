// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import type { FindModule } from "../../packages/frontend-python/src/staged/program.js";

export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly resolutions?: ProjectModuleResolutions;
}

export const isPythonFile = (name: string): boolean => name.endsWith(".py");

/**
 * Finds `a.b` as Python does: `a/b/__init__.py` or `a/b.py` in the first of `folders` that has one of them, or else a
 * folder `a/b/`, which is a package without code of its own. The names of folders end with a slash.
 */
export function moduleFinder(
  folders: readonly string[],
  textOf: (path: string) => string | undefined,
  isFolder: (path: string) => boolean,
): FindModule {
  return (module) => {
    const path = module.replaceAll(".", "/");
    for (const name of folders.flatMap((folder) => [`${folder}${path}/__init__.py`, `${folder}${path}.py`])) {
      const text = textOf(name);
      if (text !== undefined) return { name, text };
    }
    const name = folders.map((folder) => `${folder}${path}/`).find(isFolder);
    return name === undefined ? undefined : { name, text: "" };
  };
}
