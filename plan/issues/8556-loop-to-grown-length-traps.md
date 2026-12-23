---
id: 8556
title: "A loop up to a length that was set by hand traps instead of reading undefined"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: codegen
goal: crash-free
related: [3760, 4222, 4498]
---

# A loop up to a length that was set by hand traps instead of reading undefined

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

```ts
const a: number[] = [1, 2];
a.length = 5;
let s = 0;
for (let i = 0; i < a.length; i++) if (a[i] === undefined) s++;   // JS: 3
```

Ordinary and legacy abort with `RuntimeError: array element access out of bounds`, which no `catch` sees. So does the common
way to fill an array of a known size, `a.length = 1000; for (let i = 0; i < a.length; i++) a[i] = i;`, and the same with
`string[]`. Prepared is right.

`for (let i = 0; i < 1000; i++)` over the same array is right on all paths, and so is a single `a[500]`.

## Cause

A loop up to `a.length` is taken as a proof that `a[i]` is backed by memory, so the bounds check is left out. Setting
`length` only changes the number; the storage behind it stays as short as it was.

## Implementation Plan

Decide between two ways, with timings for the usual loop:

1. Setting a larger `length` grows the storage, up to a limit (see #4498 for huge ones).
2. The proof does not hold for an array whose `length` is stored to in the function or that comes from outside.

The first keeps the fast loop everywhere. Done when the three programs above are right on all paths.

Semantic fixes to the old direct-AST path are frozen (`plan/method/ir-only-development-freeze.md`). First find out which of these
programs the ordinary path lowers through the IR or shared code, and fix them there. The rest needs a decision of the owner.
