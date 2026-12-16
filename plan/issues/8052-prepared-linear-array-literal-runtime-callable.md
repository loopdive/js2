---
id: 8052
title: "Prepared linear: `runtime callable __ir_array_literal has no canonical declaration` crash"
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
goal: backend-agnostic-ir
parent: 8046
---

# The linear backend throws on an array literal

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, with the #8050 change applied:

- Input: `benchmarks/suites` as type-stripped JS behind a typed TS `run()` entry (see #8046),
  `compileMulti(…, { target: "linear", wholeProgram: prepared-program-required })`.
- The first benchmark compiled for linear, `array/push-pop`, **throws** from `src/compiler/ir-program-driver.ts:25`:

```
IrProgramDriverInvariantError: runtime callable runtime|18:__ir_array_literal has no canonical declaration
  code: 'unknown-function-ref', stage: 'resolve', unit: …bench.mjs:root:top-level-function:0
```

The same program compiles on standalone (WasmGC).

## Implementation Plan

- Find where the linear projection's runtime ABI declares runtime callables. The array literal runtime callable is
  requested by the lowered body but not declared for the linear backend.
- Either declare it for linear (if the linear runtime has an array literal implementation) or refuse at select with
  a named linear gap. Never throw an invariant error.

Acceptance:

- `array/push-pop` (JS form) on linear either compiles and returns the JS reference value, or is refused with a
  named gap.
- A regression test; no test262 IR-path regression on either backend.
