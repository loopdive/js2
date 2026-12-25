// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) The function store of the command line: a directory with one file per function and stage.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FunctionStore } from "./ir/function-objects/function-stage.js";

const COMPILER = dirname(fileURLToPath(import.meta.url));

/** Another compiler may give another answer, so each has a directory of its own, named by its files. */
function fingerprintOf(directory: string): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" }).sort()) {
    const { size, mtimeMs } = statSync(join(directory, name));
    hash.update(`${name} ${size} ${mtimeMs}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

/** A directory that cannot be read or written makes the build slower, not wrong and not a failure. */
export function openFunctionStore(cacheDir: string, compiler: string = COMPILER): FunctionStore {
  const directory = join(cacheDir, "functions", fingerprintOf(compiler));
  const fileOf = (question: string) => join(directory, `${createHash("sha256").update(question).digest("hex")}.json`);
  return {
    read(question) {
      try {
        return readFileSync(fileOf(question), "utf8");
      } catch {
        return undefined;
      }
    },
    write(question, answer) {
      const file = fileOf(question);
      const unfinished = `${file}.${process.pid}`;
      try {
        mkdirSync(directory, { recursive: true });
        writeFileSync(unfinished, answer);
        renameSync(unfinished, file);
      } catch {
        // The next build makes the function again.
      }
    },
  };
}
