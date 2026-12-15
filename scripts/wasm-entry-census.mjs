#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-entry-census.mjs — the call census (#8014, slice 1 of #7986): how often one warm call of an
// export enters each function of a module without imports.
//
//   pnpm -s census:entries <module.wasm> [--init <export>] --run <export> [--expect <JSON value>] [--tsv]
//
// `init` runs once; `run` is warmed up three times, then five calls from zeroed counters must agree, each
// call's result must equal `--expect` when given, and `run` must enter a function besides itself
// (scripts/wasm-census/count.mjs). Default output: entries per family and the top functions. With --tsv:
// `#` comment lines, then `index\tname\tentries` and one row per entered function, in index order.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { countEntries } from "./wasm-census/count.mjs";
import { shortName, summarize } from "./wasm-census/families.mjs";

const USAGE = "usage: wasm-entry-census.mjs <module.wasm> [--init <export>] --run <export> [--expect <JSON>] [--tsv]";
const OPTIONS = {
  init: { type: "string" },
  run: { type: "string" },
  expect: { type: "string" },
  tsv: { type: "boolean" },
};
const TOP_FUNCTIONS = 15;

function main(args) {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  if (positionals.length !== 1 || values.run === undefined) {
    console.error(USAGE);
    return 2;
  }
  const bytes = readFileSync(positionals[0]);
  const expect = values.expect === undefined ? undefined : JSON.parse(values.expect);
  const counted = countEntries(bytes, { init: values.init, run: values.run, expect });
  const entered = counted.filter((f) => f.entries > 0);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const census = {
    module: `sha256 ${sha256}, ${bytes.length} bytes, ${counted.length} functions`,
    call: values.init === undefined ? `${values.run}()` : `${values.run}() after ${values.init}()`,
    total: entered.reduce((sum, f) => sum + f.entries, 0),
    seconds: process.uptime().toFixed(1),
  };
  console.log((values.tsv ? tsvLines : summaryLines)(entered, census).join("\n"));
  return 0;
}

/** Comment lines, then the rows `grep -v '^#'` compares with a committed census. */
function tsvLines(entered, { module, call, total, seconds }) {
  return [
    `# module ${module}`,
    `# ${call}: total ${total} entries in ${entered.length} functions; ${seconds} s elapsed`,
    "index\tname\tentries",
    ...entered.map((f) => `${f.index}\t${f.name}\t${f.entries}`),
  ];
}

function summaryLines(entered, { module, call, total, seconds }) {
  const count = (n) => n.toLocaleString("en-US").padStart(12);
  const share = (n) => ((100 * n) / total).toFixed(1).padStart(6);
  const top = [...entered].sort((a, b) => b.entries - a.entries).slice(0, TOP_FUNCTIONS);
  return [
    `module ${module}`,
    `${call}: ${count(total).trim()} entries in ${entered.length} functions, ${seconds} s`,
    "",
    `${"entries".padStart(12)}      %  functions  family`,
    ...summarize(entered).map(
      (r) => `${count(r.entries)}${share(r.entries)}${String(r.functions).padStart(11)}  ${r.family}: ${r.label}`,
    ),
    "",
    `${"entries".padStart(12)}      %      index  top functions`,
    ...top.map((f) => `${count(f.entries)}${share(f.entries)}${String(f.index).padStart(11)}  ${shortName(f.name)}`),
  ];
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
