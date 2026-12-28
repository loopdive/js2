// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** UTS 46 and Punycode for Node's URL binding. Only the library builder needs the npm packages. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { buildSync } from "esbuild";

let binding: string | undefined;

export function idnaBinding(): string {
  if (binding !== undefined) return binding;
  const entry = createRequire(import.meta.url).resolve("tr46");
  const source = readFileSync(entry, "utf8");
  // Carry the mapping table as data. Compiling its thousands of array literals would put them all in the IR.
  const table = 'require("./lib/mappingTable.json")';
  if (!source.includes(table)) throw new Error("Cannot locate tr46's mapping table");
  const contents = source.replace(table, `JSON.parse(${table})`);
  const result = buildSync({
    stdin: { contents, resolveDir: dirname(entry) },
    bundle: true,
    format: "cjs",
    platform: "neutral",
    mainFields: ["main"],
    charset: "utf8",
    loader: { ".json": "text" },
    minifyIdentifiers: true,
    minifyWhitespace: true,
    write: false,
  });
  binding = result.outputFiles[0]!.text;
  return binding;
}
