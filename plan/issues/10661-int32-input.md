---
id: 10661
title: Keep the original f64 input to JavaScript bitwise conversions
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [3739, 9412, 10523]
---

## Motivation

Rebuilding a number from arbitrary integer bits can require a check for
tagged NaNs on Linear Memory. The input of ToInt32 is already a number.
On c8a0f60c659 the isolated TypeScript 5.9.3 getObjectFlags loop compiles
to 1,401 bytes of linear Wasm and 13,778 bytes of LLVM text for arm64.
These are code sizes for one loop. The full checker needs a separate run.

## Implementation Plan

- In `src/backend/wasmgc/lowering/wasm-int32-coercion.ts` preserve the
  original f64 in one of the three shared locals. Keep the existing
  integer bias, range checks and exact low-word calculation. Read the
  original bits only when the integer comparison misses. Keep
  `int32CoercionEnd` in sync with the emitted operations and locals.
- In `src/ir/lower-generic.ts` reuse the scratch allocator for the f64
  and two i64 locals. Remove duplicate allocation code. Use the same
  lazy scratch provider in the lowering context, binary operations and
  intrinsics, including Math.imul, Math.clz32 and unsigned conversion.
- Verify the conversion against JavaScript, including all exponent
  classes, fractions, NaNs, signed zero, infinities and two-operand
  operations. Reject a near match with a different temporary. Compare
  both backends on the same selected Test262 cases before and after.
  Check the loop size again and require no integer-to-float bit cast
  of the original input in the generated conversion.

## Verification

Against c8a0f60c659e, the same loop over 16,384 calls to getObjectFlags
shrank from 1,401 to 1,117 bytes of linear Wasm and from 13,778 to 12,162
bytes of LLVM IR. The linked ARM64 batch function shrank from 82 to 72
instructions. Both executables still occupy 55,552 bytes.

Median warm microseconds per batch across 16 balanced groups per input
kind, with 40 warmups and 41 timed samples per process on a busy machine.

| Flags      | Native before | Native after | Node 25.9.0 | Bun AOT 1.5.0 |
| ---------- | ------------: | -----------: | ----------: | ------------: |
| Fractional |            17 |           16 |       13.17 |         64.98 |
| Integral   |            15 |         11.5 |       12.06 |         80.29 |

Both paired 95% bootstrap intervals include parity (0.85–2.56 and
0.79–2.22). Only the code size reduction is established. This isolated
loop measures neither the full TypeScript checker nor build time or memory.

- 194 tests in 16 files passed with one worker and IR allocation checks.
- On both standalone WasmGC and Linear Memory, each revision agreed
  with JavaScript on 361 pairs of number inputs and passed the same
  25 selected Test262 cases for bitwise operations, imul and clz32.
- Type checking and lint passed.
