// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The Python files that a program can import. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FindModule } from "../src/frontend/python/staged/program.js";

/** Those in `folder`. */
export const besides =
  (folder: string): FindModule =>
  (name) => {
    const path = `${join(folder, ...name.split("."))}.py`;
    return existsSync(path) ? { name: path, text: readFileSync(path, "utf8") } : undefined;
  };
