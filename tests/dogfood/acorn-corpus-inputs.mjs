// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The acorn dogfood corpus as parse inputs: each file of `corpus/` with the options the oracle parses it with.
// Shared by the host differential (`acorn-corpus.mjs`) and the Prepared-path driver (`acorn-prepared-walls.mjs`),
// and free of compiler imports so either can load it alone.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CORPUS_DIR = join(dirname(fileURLToPath(import.meta.url)), "corpus");

/** `{ name, source, options }` per corpus file, in name order; a `*.module.js` file is parsed as a module. */
export function corpusInputs() {
  return readdirSync(CORPUS_DIR)
    .filter((file) => file.endsWith(".js"))
    .sort()
    .map((file) => ({
      name: `corpus/${file}`,
      source: readFileSync(join(CORPUS_DIR, file), "utf8"),
      options: { ecmaVersion: 2025, sourceType: file.endsWith(".module.js") ? "module" : "script" },
    }));
}
