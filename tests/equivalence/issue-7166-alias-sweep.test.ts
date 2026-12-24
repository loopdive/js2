// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { expectSameOnAllLanes } from "./issue-7166-harness.js";
import { aliasSweepCases } from "./issue-7166-alias-sweep.js";
import { SWEEP_SAME_AS_MAIN } from "./issue-7166-alias-sweep-known.js";

// Generated use-form sweep (issue-7166-alias-sweep.ts). The default run is a
// thinned slice (the mixed source, `a.sort()`); JS2WASM_FULL_SWEEP=1 runs all
// 2,328 programs. Rows in SWEEP_SAME_AS_MAIN fail identically on main
// (measured head vs base, see issue-7166-alias-sweep-known.ts) and are skipped.
describe("#7166 alias use-form sweep", () => {
  for (const [name, src] of aliasSweepCases(process.env.JS2WASM_FULL_SWEEP === "1")) {
    (SWEEP_SAME_AS_MAIN.has(name) ? it.skip : it)(name, () => expectSameOnAllLanes(src, "probe.js"));
  }
});
