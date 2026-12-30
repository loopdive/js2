// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164: the generated sweep over every way an array can grow (the issue's story is in
// issue-7164-externref-vec-length-growth.test.ts).
import { describe } from "vitest";
import { type Row, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";
import { LEAK_SETUPS, LEAK_SUMMARY, SWEEP, SWEEP_PRELUDE } from "./issue-7164-length-update-sweep-cases.js";

// Each result index is summarised as presence (P/H), forEach visit (V/S) and
// value class (u undefined / n null / O object / v other): a slot that growth
// added must read as Node reads it.
describe("#7164 generated sweep: grown slots read as in Node", () => {
  // The first row compiles its entire module. Grouping by setup bounds that work
  // and keeps update-only cases free of a plain length assignment elsewhere.
  for (const [setupName, setup] of Object.entries(LEAK_SETUPS)) {
    rowsAgreeWithNode(
      Object.entries(SWEEP).map(([name, expr]): Row => [`${setupName}: ${name}`, `${setup} return leakSum(${expr});`]),
      { prelude: `${SWEEP_PRELUDE}${LEAK_SUMMARY}` },
    );
  }
});
