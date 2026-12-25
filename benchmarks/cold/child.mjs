// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) One cold run in a fresh process: from the module bytes, or the program text, to the first result.
//
//   node child.mjs '<job as JSON>'      (see `ColdLane` and `ColdCall` in measure.mjs)
//
// The file is in memory before the clock starts, so the disk is not measured. V8 runs with its default flags.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import vm from "node:vm";

import { loadRuntimeInput } from "../../tests/dogfood/acorn-runtime-input.mjs";
import { SCRIPT_GLOBAL } from "./script.mjs";

/** How each kind of program is loaded and started. Both return the program's exports. */
const START = {
  wasm(bytes) {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
    exports.__module_init?.();
    return exports;
  },
  js(text) {
    new vm.Script(text).runInThisContext();
    return globalThis[SCRIPT_GLOBAL];
  },
};

const { kind, file, entry, args, input } = JSON.parse(process.argv[2]);
const program = readFileSync(file, kind === "js" ? "utf8" : undefined);
const inputText = input && readFileSync(input, "utf8");

const loadStarted = performance.now();
const exports = START[kind](program);
let ms = performance.now() - loadStarted;
// Handing over the input is the work of the host, not of the program.
if (inputText) loadRuntimeInput(exports, inputText);
const callStarted = performance.now();
const result = Number(exports[entry](...args));
ms += performance.now() - callStarted;
console.log(JSON.stringify({ us: ms * 1000, result: String(result) }));
