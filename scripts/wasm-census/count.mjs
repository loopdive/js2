// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-census/count.mjs — entries per function of one warm call (#8014, slice 1 of #7986).
//
// countEntries compiles the module (instrument.mjs rewrites only a valid one) and checks that it exports `init`
// and `run`. It instruments the module, instantiates the copy without imports, calls `init` once, warms `run` up
// three times and then counts five more calls of it, each from zeroed counters. The five must agree: a call that is
// still cold or that varies has no single count. A `run` that enters no function besides itself is refused too: in
// a raw module, its work was folded away at compile time. An optimizer may inline every callee, so the check is off
// for a module the caller marks `optimized`.

import { inspect } from "node:util";
import { instrumentEntries } from "./instrument.mjs";

const WARM_UPS = 3;
const MEASURED = 5;

/** Entries of one warm call of `run`, per function in index order: [{ index, name, entries }]. */
export function countEntries(bytes, { init, run, expect, optimized }) {
  const original = attempt("compiling the module", () => new WebAssembly.Module(bytes));
  const exported = WebAssembly.Module.exports(original).filter((e) => e.kind === "function");
  const missing = [init, run].find((name) => name !== undefined && !exported.some((e) => e.name === name));
  if (missing !== undefined) throw new Error(`census: ${missing}() is not an exported function`);
  const { binary, functions } = instrumentEntries(bytes);
  const { exports } = attempt("instantiating the copy", () => new WebAssembly.Instance(new WebAssembly.Module(binary)));
  const counters = new BigUint64Array(exports.__census_memory.buffer, 0, functions.length);
  const call = (name) => attempt(`${name}()`, () => exports[name]());
  const measure = () => {
    const result = call(run);
    if (expect !== undefined && !Object.is(result, expect)) {
      throw new Error(`census: ${run}() returned ${inspect(result)}, expected ${inspect(expect)}`);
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
  if (!optimized && counted.filter((f) => f.entries > 0).length < 2) {
    throw new Error(`census: ${run} enters no function besides itself (folded away, unless the module is optimized)`);
  }
  return counted;
}

/** Runs `step`; what it throws (a compile error, a trap, a WebAssembly exception) becomes an error naming `what`. */
function attempt(what, step) {
  try {
    return step();
  } catch (cause) {
    const thrown = cause instanceof WebAssembly.Exception ? "a WebAssembly exception" : String(cause);
    throw new Error(`census: ${what} threw ${thrown}`, { cause });
  }
}
