---
id: 10043
title: "Tail calls and function objects read code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10030]
related: [9375, 9471, 8731, 9945, 9963, 10007, 10030]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10043 — Tail calls and function objects read code in columns

Sixth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

The last two of the final steps look at all 2,561 functions of Acorn's program and change few of them:
`postponeFunctionObjects` 24, `replaceTailFrames` 286. Both took objects, so what the steps before them had written was
described in the search index (`code-columns.ts`) once more, only for these two.

## Implementation Plan

- `finalizeInternalGcProgram` answers the program in columns: it packs the code in front of these two steps, not
  `prepared-lowering.ts` behind them. The two profile steps behind it still take objects.
- Both steps find the functions to change with a plain loop over the rows. A search index is not needed for that.
- `postponeFunctionObjects` replaces rows. `sharedFunctionMetadata` answers what takes the place of a call, instead of
  editing the instructions written so far.
- `replaceTailFrames` still rewrites its few functions as objects: `replaceTailCalls` is the one rule for tail positions
  in both compilers.
- `withEmptiedArray` puts its code behind a copy of the start's rows.
- Acceptance: same bytes in both backends. Quality: no second version of a step.

## Result (2026-12-27)

Acorn, Node 24, two pairs of builds in turn, in ms:

| Part | Before | After |
| --- | --- | --- |
| Function objects | 80, 108 | 45, 40 |
| Tail calls | 174, 214 | 89, 89 |
| Writing the columns and sharing locals | 155, 178 | 151, 150 |
| Together | 409, 500 | 285, 279 |

Same bytes: Acorn, the 805 programs of `scripts/prepared-byte-identity.mts`, and 28 builds for linear memory and with
host services, with and without a source map.

Two differences that no compiled program shows, only hand-built modules: what replaces a call or a read has the source
position of what it replaces, where it had none, and where several instructions share one nested list the names of the
shared metadata can come in another order.

A quick build for linear memory writes the columns and reads them again, which it did not do before: about 0.08 s for a
program of 600 functions, in a build of 29 s. That goes away once this backend reads columns.
