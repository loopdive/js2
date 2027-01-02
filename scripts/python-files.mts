// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The Python files that a program can import. */
import { existsSync, readFileSync } from "node:fs";
import { moduleFinder } from "../src/compiler/python-files.js";
import type { FindModule } from "../packages/frontend-python/src/staged/program.js";

/** Those in `folders`, such as the program's own and one that `pip install --target` has the packages in. */
export const besides = (...folders: readonly string[]): FindModule =>
  moduleFinder(
    folders.map((folder) => (folder === "." ? "" : `${folder}/`)),
    (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    existsSync,
  );
