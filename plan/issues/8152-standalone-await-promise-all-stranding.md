---
id: 8152
title: "Standalone: inline `await Promise.all(...)` traps or resolves empty, and awaits do not suspend under compileProject"
status: ready
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: m
feasibility: medium
task_type: bugfix
area: compiler
language_feature: async-await
goal: architecture
related: [5367, 8147]
---

# #8152 — `await Promise.all(...)` on standalone under `compileProject`

Found by #8147 while it retargeted `tests/issue-5367-await-promise-all-inline.test.ts`
from the removed JS host lane to `--target standalone`. Main never ran these
rows on standalone, so this is an exposed gap, not a regression.

## Reproduction

Untyped two-file `.js` project, `compileProject(..., { target: "standalone",
experimentalIR: true, deferTopLevelInit: true })`, driven by an in-module
`runRow` that records the verdict through `.then(onFulfilled, onRejected)`,
then `__drain_microtasks()`. Measured 2026-12-18 on the #8147 branch:

| Row | Expected | Standalone |
|---|---|---|
| p3 `await Promise.all([Promise.resolve(1), Promise.resolve(2)])` | `[1,2]\|2\|1` | trap: dereferencing a null pointer |
| p4 `await Promise.all(ps)` | `[1,2]\|2\|1` | trap: dereferencing a null pointer |
| p5 `await Promise.all([7,8].map(fn))` | `[7,8]\|s7\|s8\|e7\|e8` | `[]\|s7\|e7\|s8\|e8` |
| p6 `await a; await b` | `7,8\|s7\|s8\|e7\|e8` | `7,8\|s7\|e7\|s8\|e8` |
| p7 `await Promise.all([fn(0), fn(1)])` | `[0,1]\|s0\|s1\|e0\|e1` | `[]\|s0\|e0\|s1\|e1` |
| p8 hono createPool | `3\|0\|[0,1,2]\|[0,1,2]` | `0\|0\|[]\|[0,1,2]` |

Two separate symptoms:

1. Inline `Promise.all` either traps or resolves to an empty array.
2. `await gate` inside the async arrow `fn` does not suspend: the second
   call's `s8` comes after the first call's `e7`.

A third shape strands (the `.then` callback never runs): dispatching through an
array of async functions whose results differ in type, for example
`const rows = [p1, p2]` with `p1: Promise<number>` and `p2: Promise<string>`,
then `rows[i - 1]().then(...)`. A homogeneous array, or a direct call, settles.
The repro was `.tmp/repro-5367-standalone-stranded.ts` on the #8147 worktree.

## Acceptance

- The `it.fails` rows in `tests/issue-5367-await-promise-all-inline.test.ts`
  pass and are flipped to `it`.
- A test row covers the heterogeneous-array dispatch.
