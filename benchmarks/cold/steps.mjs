// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11078) The steps of a first run in Node.js, one definition for every benchmark: `startup` loads the program, `init`
// runs its top-level code, `cold` is the first call.
import { performance } from "node:perf_hooks";
import vm from "node:vm";

import { SCRIPT_GLOBAL } from "./script.mjs";

/** The clock that a module with QuickJS asks its host for, `EMBEDDER_CLOCK`. */
const CLOCK = { env: { __date_now: Date.now } };

/** How each kind of program is loaded, and then started, which returns its exports. */
export const KINDS = {
  wasm: {
    load: (bytes) => new WebAssembly.Module(bytes),
    start(module, page) {
      const { exports } = page ? page.startOnPage(module) : new WebAssembly.Instance(module, CLOCK);
      exports.__module_init?.();
      return exports;
    },
  },
  js: {
    load: (text) => new vm.Script(text),
    start(script, page) {
      if (page) globalThis.document = page.mockDocument;
      script.runInThisContext();
      return globalThis[SCRIPT_GLOBAL];
    },
  },
};

/** What `step` returns, and how long it took in microseconds. */
export function timed(step) {
  const started = performance.now();
  const value = step();
  return [value, (performance.now() - started) * 1000];
}
