// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4424 — the ordinary pipeline's entry to value numbering, off unless `JS2WASM_IR_GVN` asks for it. The pass itself,
// its rules and the modes are in `gvn-core.ts`.

import { type GvnCounters } from "./gvn-core.js";
import { readEnv } from "../../env.js";
export type { GvnOptions } from "./gvn-core.js";

const stats = { merged: 0, poisoned: 0, functions: 0 };
if (readEnv("JS2WASM_IR_GVN_DEBUG") === "1") {
  process.on("exit", () => {
    if (stats.merged > 0 || stats.poisoned > 0) {
      process.stderr.write(`[ir-gvn] functions=${stats.functions} merged=${stats.merged} poisoned=${stats.poisoned}\n`);
    }
  });
}

const recordedCounters = new WeakSet<GvnCounters>();

/** Publish one completed or partially failed transaction exactly once. */
export function recordLegacyGvnCountersOnce(counters: GvnCounters): void {
  if (recordedCounters.has(counters)) return;
  recordedCounters.add(counters);
  stats.functions += counters.functions;
  stats.merged += counters.merged;
  stats.poisoned += counters.poisoned;
}
