---
id: 8051
title: "Prepared: string-builder invariant crash on a `s += a[i]` loop in a typed function"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
---

# The compiler throws instead of refusing or compiling

## Problem (measured)

Measured 2026-12-16 on main `6d7ca8d0`. The program is
`compileMulti({ "acorn.mjs": <acorn 8.16.0 dist>, "__npm-compat-benchmark.ts": driver }, …)`,
`wholeProgram: prepared-program-required`, target `standalone`. The driver:

```ts
import { parse } from "./acorn.mjs";
export function __npmCompatBenchmark(iterations: number, runtimeSeed: number): number {
  const chunks = ["var a = 1; ", "function f(x) { return x + a; }"];
  let input = "";
  for (let c = 0; c < chunks.length; c++) input += chunks[c];
  // … parse(input + …) in a loop, return a number
}
```

The compile **throws** `PreparedIrProgramInvariantError: …__npm-compat-benchmark.ts:root:top-level-function:0:
string-builder slot 0 has a write that is neither "" nor an owned append of itself` (reported twice). An invariant
error is a compiler bug: the unit must either compile or be refused at select.

Replacing the loop with `const input = chunks.join("")` compiles, and the program runs correctly.

## Implementation Plan

- Reduce the repro without Acorn first. The guess, not yet verified, is that the `chunks[c]` element read (a
  dynamic or non-owned string) is the trigger.
- Find the string-builder slot planning that claims `input` as an owned-append builder, and the write it does not
  model.
- Fix the claim, so a write the builder cannot own leaves the slot an ordinary string slot, or refuse at select.
  Never claim the slot and then throw.

Acceptance:

- The reduced repro compiles and produces the same string as Node.
- The test lands as a regression test.
- No `check:prepared-bytes` change outside string-builder programs; no test262 IR-path regression.
