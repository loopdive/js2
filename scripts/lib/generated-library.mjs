// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The end of a script that writes modules of `src/stdlib/generated/` (#7172, #8873).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { format, resolveConfig } from "prettier";

/** Writes each `{ path, text }`, formatted. With the argument `--check` it only says which files `script` has to write again. */
export async function writeGenerated(files, script) {
  for (const { path, text } of files) {
    const formatted = await format(text, { ...(await resolveConfig(path)), filepath: path });
    if (existsSync(path) && readFileSync(path, "utf8") === formatted) continue;
    if (process.argv.includes("--check")) {
      console.error(`${path} is not current: run node ${script}`);
      process.exitCode = 1;
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, formatted);
    }
  }
}
