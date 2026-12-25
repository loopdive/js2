---
id: 9352
title: "Linear memory never gives back a string or object that crossed the boundary"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
language_feature: strings
goal: performance
related: [8513, 8531, 8980, 9314]
---

# #9352 — Linear memory never gives back a string or object that crossed the boundary

## Problem

With `ir: true` and linear memory, every string or object that crossed the exports stayed in memory for good: 2,000 calls of
`(s) => s.length` with 16,384 units grew it by 64 MB. A long-running program, or a native embedder, runs out of memory.

An exported function gives back what it allocated unless something older refers to it (#8513). One call of the program
needs several calls of the module, though: one makes a string, the next puts it into the table of the bridge, the next calls
the program, and the last ones read the result. The table is older than each of them, so each of them kept its memory.

## Implementation Plan

- One region around all the calls that belong together. `VALUES_BEGIN` and `VALUES_END` (`value-bridge-abi.ts`) are the exports
  that begin and end it. The table is made at its beginning and dropped at its end, so it is part of what goes.
- The regions stay the mechanism that decides: whatever the program holds by then (a write into something older, or a
  global) keeps the region's memory, as in a single call.
- `src/backend/linear/host-regions.ts` has the regions of calls from the host. `entry` moves there from
  `memory-regions.ts`, which keeps the mechanism.
- `src/runtime/value-bridge.ts` puts the pair around a call and around the look at waiting promises. Only the outermost of
  such calls does, because JavaScript may call the program from within one.
- A call of the program that waits for the page, while the page calls the program, holds only objects older than the inner
  region. It goes on in a new region, as before.
- Found by the review, and older than this change: when a loop of the waiting call had a region of its own (after 16 KB),
  the program then hung, because that region was no longer among the open ones. Now that region stays as it is.
- Modules without a bridge, and WasmGC, get none of this.
- Quality: no second mechanism for freeing; no list of what to free.

## Result

Memory in MB before → after 2,000 calls each with 16,384 units (20,000 for the object), one module, 2026-12-25:

| Calls | Before | Now |
|---|---|---|
| `(s) => s.length` | 0.1 → 64 | 0.1 → 0.1 |
| `(s) => s` | 64 → 128 | 0.1 → 0.1 |
| `(n) => "abcdefgh".repeat(n / 8)` | 128 → 192 | 0.1 → 0.1 |
| `(o) => ({ a: o.a + 1, b: [o.b, "x"] })` | 192 → 224 | 0.1 → 0.1 |
| throw an error with the text | 224 → 288 | 0.1 → 0.1 |

Time per call is the same within noise (Node 22.24, 8 units 2.0 µs in and 2.2 out; 16,384 units 92 and 23, were 107 and 35).

Tests: `tests/issue-9352-memory-of-crossing-values.test.ts`.

## Not part of this

- While a promise that JavaScript waits for is open, the table stays, and so does what crosses meanwhile. Async exports do not
  compile on linear memory yet; a function that returns a promise does.
- A call that keeps something keeps everything that crossed for it, also a long string it only looked at.
- An embedder that uses the exports by itself has to call the pair, too.
