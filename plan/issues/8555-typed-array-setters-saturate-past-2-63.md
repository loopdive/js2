---
id: 8555
title: "DataView setters and TypedArray fill clamp large numbers instead of wrapping"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: codegen
goal: correctness
related: [8485, 3760]
---

# DataView setters and TypedArray fill clamp large numbers instead of wrapping

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

ToInt32 and its relatives take a number modulo 2^32. Two groups of writes clamp instead:

| Program | JavaScript | Ordinary, legacy |
| --- | --- | --- |
| `d.setInt32(0, 1e19)`, read back | -1981284352 | -1 |
| `d.setUint32(0, -1e19)`, read back | 1981284352 | 0 |
| `d.setUint8(0, 2 ** 64 + 4096)`, read back | 0 | 255 |
| `new Uint32Array(2).fill(Infinity)[0]` | 0 | 2147483647 |
| `new Int32Array(2).fill(1e19)[0]` | -1981284352 | 2147483647 |

Prepared is right in all five.

## Cause

- `integerToI64Instrs` in `src/codegen/dataview-native.ts` handles the infinities and then uses `i64.trunc_sat_f64_s`, which
  clamps from 2^63 on.
- `fill` clamps already at 2^31 for a value that is not an int32. The place has not been looked up.

## Implementation Plan

Use the conversion that #8485 gave ToInt32 (hardware below 2^63, the exact way above) in both places, not a third one.
Done when the five programs above give the JavaScript answer on all paths, in one test.

Semantic fixes to the old direct-AST path are frozen (`plan/method/ir-only-development-freeze.md`). First find out which of these
programs the ordinary path lowers through the IR or shared code, and fix them there. The rest needs a decision of the owner.
