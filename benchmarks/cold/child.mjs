// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) One cold run in a fresh process: from the module bytes, or the program text, to the first result.
//
//   node child.mjs '<job as JSON>'      (see `ColdLane` and `ColdCall` in measure.mjs)
//
// The file is in memory before the clock starts, so the disk is not measured. V8 runs with its default flags.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import { loadRuntimeInput } from "../../tests/dogfood/acorn-runtime-input.mjs";
import { KINDS, timed } from "./steps.mjs";

const { kind, file, entry, args, input, page: pageFile, settled } = JSON.parse(process.argv[2]);
const content = readFileSync(file, kind === "js" ? "utf8" : undefined);
// The page is there before the program, like the browser's.
const page = pageFile && (await import(pathToFileURL(pageFile)));
const inputText = input && readFileSync(input, "utf8");

const { load, start } = KINDS[kind];
const [program, startup] = timed(() => load(content));
const [exports, init] = timed(() => start(program, page));
// Handing over the input is the work of the host, not of the program.
if (inputText) loadRuntimeInput(exports, inputText);
const callStarted = performance.now();
let result = Number(exports[entry](...args));
if (settled) {
  result = exports[settled]();
  // The module ran its promise jobs itself. Those of JavaScript run when this code waits.
  while (kind === "js" && Number.isNaN(result)) {
    await new Promise(setImmediate);
    result = exports[settled]();
  }
}
const cold = (performance.now() - callStarted) * 1000;
console.log(JSON.stringify({ steps: { startup, init, cold }, result: String(result) }));
