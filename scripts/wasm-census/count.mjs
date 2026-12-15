// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-census/count.mjs — entries per function of one warm call (#8014, slice 1 of #7986).
//
// countEntries instruments the module, instantiates it without imports, calls `init` once, warms `run` up
// three times and then counts five more calls of it, each from zeroed counters. The five must agree: a call
// that is still cold or that varies has no single count. An export that enters no function besides itself
// is refused too, as its work was folded away at compile time.

import { instrumentEntries } from "./instrument.mjs";

const WARM_UPS = 3;
const MEASURED = 5;

/** Entries of one warm call of `run`, per function in index order: [{ index, name, entries }]. */
export function countEntries(bytes, { init, run, expect }) {
  const { binary, functions } = instrumentEntries(bytes);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary), {});
  const counters = new BigUint64Array(exports.__census_memory.buffer, 0, functions.length);
  const call = (name) => {
    if (typeof exports[name] !== "function") throw new Error(`census: the module exports no function ${name}`);
    return exports[name]();
  };
  const measure = () => {
    const result = call(run);
    if (expect !== undefined && result !== expect) {
      throw new Error(`census: ${run}() returned ${result}, expected ${expect}`);
    }
  };
  if (init !== undefined) call(init);
  for (let i = 0; i < WARM_UPS; i++) measure();
  let first;
  for (let i = 1; i <= MEASURED; i++) {
    counters.fill(0n);
    measure();
    first ??= counters.slice();
    const differing = functions.find(({ index }) => counters[index] !== first[index]);
    if (differing !== undefined) {
      const { index, name } = differing;
      throw new Error(
        `census: measured call ${i} of ${run} enters function ${index} (${name}) ${counters[index]} times, ` +
          `the first ${first[index]} times`,
      );
    }
  }
  const counted = functions.map((f) => ({ ...f, entries: Number(first[f.index]) }));
  if (counted.filter((f) => f.entries > 0).length < 2) {
    throw new Error(`census: ${run} enters no function besides itself; its work was folded away`);
  }
  return counted;
}
