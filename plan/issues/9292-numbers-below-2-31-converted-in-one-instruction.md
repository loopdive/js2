---
id: 9292
title: "IR: a number below 2**31 is converted to 32 bits by the fast instruction"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: bitwise-operators
es_edition: multi
goal: performance
related: [8951, 9224, 9277]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9292 — Numbers below 2\*\*31, converted to 32 bits

## Problem

`x | 0`, `x >>> 0`, a store into an `Int32Array` and `Math.imul` convert a number to 32 bits. `emitWasmInt32Coercion`
looks at the exponent and takes `i64.trunc_sat_f64_s` below 2\*\*63. Engines have no single instruction for a saturating
conversion: V8 adds tests around it, and the conversion alone costs more than the arithmetic around it. 126 of the 198
glorp programs contain this conversion, and nearly every number that they convert is below 2\*\*31.

## Implementation Plan

- `src/backend/wasmgc/lowering/wasm-int32-coercion.ts`, the one place that all users share: choose by the exponent, which
  is there already.
  - Below 2\*\*31: `i32.trunc_f64_s`. -(2\*\*31) itself has the exponent 31 and goes to the next choice, so nothing traps.
  - Below 2\*\*63: `i64.trunc_f64_s` and the low word. It needs no saturation, because the exponent bounds the number.
  - From there on as before: the shifted significand below 2\*\*84, else 0 (also NaN and the infinities).
- The three choices have one shape, so one helper builds them, in place of hand-nested `if`s.
- Acceptance: the answers of `ToInt32` around every power of two where a choice changes, on both backends; the programs
  are faster; no second copy of the conversion.

## Result

All 198 programs, WasmGC, compared with V8 (geometric mean, cloud VM with other work on it, on top of #9277): 1.45x
without this change, 1.33x with it, and 81 instead of 69 programs are faster than V8. All answers are right. Examples
in ms, without and with: sparse-normal-projection 33.2 and 7.3, link-graph-rank 4.8 and 2.7, snowmelt-degree-day 3.8 and
1.9, schroeder-audio 2.5 and 1.4.

The cost: numbers from 2\*\*31 to 2\*\*63 pass one more test. A loop that converts only such numbers took about 4.0 ns
instead of 3.1 ns per conversion. Each conversion is about 17 bytes longer.

A review ran the emitted code against V8's `x | 0` on 2.14 million bit patterns (all exponents, denormals, NaN payloads),
also after Binaryen's `-O4`: no difference and no trap.
