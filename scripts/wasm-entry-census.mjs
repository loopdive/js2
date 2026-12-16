#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-entry-census.mjs — the call census (#8014, slice 1 of #7986): how often one warm call of an
// export enters each function of a module without imports.
//
//   pnpm -s census:entries <module.wasm> [--init <export>] --run <export> [--expect <JSON>] [--optimized] [--tsv]
//
// `init` runs once; `run` is warmed up three times, then five calls from zeroed counters must agree, each
// call's result must be `--expect` (Object.is) when given, and `run` must enter a function besides itself
// unless the module is `--optimized` (scripts/wasm-census/count.mjs). Default output: entries per family and
// the top functions. With --tsv: `#` comment lines, then `index\tname\tentries` and one row per entered
// function, in index order. Names show a backslash, tab, CR or LF as `\\`, `\t`, `\r` or `\n`, so a row
// keeps its three columns. Exit 2 on a usage error, 1 when the census fails.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { countEntries } from "./wasm-census/count.mjs";
import { shortName, summarize } from "./wasm-census/families.mjs";

const USAGE =
  "usage: wasm-entry-census.mjs <module.wasm> [--init <export>] --run <export> [--expect <JSON>] [--optimized] [--tsv]";
const OPTIONS = {
  init: { type: "string" },
  run: { type: "string" },
  expect: { type: "string" },
  optimized: { type: "boolean" },
  tsv: { type: "boolean" },
};
const TOP_FUNCTIONS = 15;
const ESCAPES = { "\\": "\\\\", "\t": "\\t", "\r": "\\r", "\n": "\\n" };

function main(args) {
  const options = parseOptions(args);
  if (options === undefined) return 2;
  const { path, init, run, expect, optimized, tsv } = options;
  const bytes = readFileSync(path);
  const counted = countEntries(bytes, { init, run, expect, optimized });
  const entered = counted.filter((f) => f.entries > 0);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const census = {
    module: `sha256 ${sha256}, ${bytes.length} bytes, ${counted.length} functions`,
    call: init === undefined ? `${run}()` : `${run}() after ${init}()`,
    total: entered.reduce((sum, f) => sum + f.entries, 0),
    seconds: process.uptime().toFixed(1),
  };
  console.log((tsv ? tsvLines : summaryLines)(entered, census).join("\n"));
  return 0;
}

/** The options and the module's path; on a usage error, undefined after printing the error and USAGE. */
function parseOptions(args) {
  try {
    const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
    if (positionals.length !== 1 || values.run === undefined) throw new Error("one module and --run are required");
    const expect = values.expect === undefined ? undefined : JSON.parse(values.expect);
    return { ...values, expect, path: positionals[0] };
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return undefined;
  }
}

/** Comment lines, then the rows `grep -v '^#'` compares with a committed census. */
function tsvLines(entered, { module, call, total, seconds }) {
  return [
    `# module ${module}`,
    `# ${call}: total ${total} entries in ${entered.length} functions; ${seconds} s elapsed`,
    "index\tname\tentries",
    ...entered.map((f) => `${f.index}\t${escaped(f.name)}\t${f.entries}`),
  ];
}

/** Entries per family, then the most entered functions, each in four aligned columns. */
function summaryLines(entered, { module, call, total, seconds }) {
  const columns = (entries, percent, n, label) =>
    `${entries.padStart(12)}${percent.padStart(6)}${n.padStart(11)}  ${label}`;
  const count = (n) => n.toLocaleString("en-US");
  const share = (n) => ((100 * n) / total).toFixed(1);
  const top = [...entered].sort((a, b) => b.entries - a.entries).slice(0, TOP_FUNCTIONS);
  return [
    `module ${module}`,
    `${call}: ${count(total)} entries in ${entered.length} functions, ${seconds} s`,
    "",
    columns("entries", "%", "functions", "family"),
    ...summarize(entered).map((r) =>
      columns(count(r.entries), share(r.entries), String(r.functions), `${r.family}: ${r.label}`),
    ),
    "",
    columns("entries", "%", "index", "top functions"),
    ...top.map((f) => columns(count(f.entries), share(f.entries), String(f.index), escaped(shortName(f.name)))),
  ];
}

const escaped = (name) => name.replace(/[\\\t\r\n]/g, (c) => ESCAPES[c]);

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
