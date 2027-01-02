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
import vm from "node:vm";

import { loadRuntimeInput } from "../../tests/dogfood/acorn-runtime-input.mjs";
import { SCRIPT_GLOBAL } from "./script.mjs";

/** The clock that a module with QuickJS asks its host for, `EMBEDDER_CLOCK`. */
const CLOCK = { env: { __date_now: Date.now } };

/** How each kind of program is loaded and started. Both return the program's exports. */
const START = {
  wasm(bytes, page) {
    const module = new WebAssembly.Module(bytes);
    const { exports } = page ? page.startOnPage(module) : new WebAssembly.Instance(module, CLOCK);
    exports.__module_init?.();
    return exports;
  },
  js(text, page) {
    if (page) globalThis.document = page.mockDocument;
    new vm.Script(text).runInThisContext();
    return globalThis[SCRIPT_GLOBAL];
  },
};

const { kind, file, entry, args, input, page: pageFile, settled } = JSON.parse(process.argv[2]);
const program = readFileSync(file, kind === "js" ? "utf8" : undefined);
// The page is there before the program, like the browser's.
const page = pageFile && (await import(pathToFileURL(pageFile)));
const inputText = input && readFileSync(input, "utf8");

const loadStarted = performance.now();
const exports = START[kind](program, page);
let ms = performance.now() - loadStarted;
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
ms += performance.now() - callStarted;
console.log(JSON.stringify({ us: ms * 1000, result: String(result) }));
