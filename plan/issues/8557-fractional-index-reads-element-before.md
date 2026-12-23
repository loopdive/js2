---
id: 8557
title: "a[i] with a fraction in i reads the element before it"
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
related: [3760, 8382]
---

# a[i] with a fraction in i reads the element before it

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

`a[0.5]` names a property that an array does not have, so it is `undefined`. With `a = [1, 2, 3]`:

| Program | JavaScript | Ordinary | Legacy |
| --- | --- | --- | --- |
| `for (let i = 0; i < 3; i += 0.5) s = s * 2 + (a[i] === undefined ? 1 : 5)` | 231 | 315 | 315 |
| `const m = 2.5; for (let i = m; i < 3; i++) s = s * 2 + (a[i] === undefined ? 1 : 5)` | 1 | 5 | 5 |
| `const m = 2.5; for (let i = m - 1; i < 3; i++) s += a[i]` | NaN | NaN | 5 |
| `const m = 2.5; let i = m - 1; while (i < 3) { s += a[i]; i++; }` | NaN | NaN | 5 |

Prepared is right in all of them. `let i = 1.5; a[i] === undefined` outside of a loop is right everywhere.

## Cause

The index is cut to an integer without a test for a fraction, on the ordinary path in the comparison with `undefined`, on the
legacy path in every read. The branch of #3760 has the same answers.

## Implementation Plan

Find the reads that cut the index. Leave the test out only where the index is proven to be an integer: `readsAtInteger`
(#3760) answers that for loop counters. Done when the four programs are right on all paths and the timings of the usual
loops with an integer counter do not change.

Semantic fixes to the old direct-AST path are frozen (`plan/method/ir-only-development-freeze.md`). First find out which of these
programs the ordinary path lowers through the IR or shared code, and fix them there. The rest needs a decision of the owner.
