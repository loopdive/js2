---
id: 10802
title: "Constructors fill their fields in one step in a program with a proxy"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9597, 10791]
layer-budget-allow-output:
  count: 43
  reason: "2027-01-01: reads the form that assignments have beside a proxy, and runs in the block around a body"
---

# #10802 — Constructors fill their fields in one step in a program with a proxy

## Problem

`this.pos = pos; this.end = end; …` at the start of a constructor is one step for a new wide record (#9597). In a program that
makes a proxy and calls `Object.setPrototypeOf`, no constructor got that step: there each assignment asks first if the
receiver is a proxy or linked to one, and only then if it is an ordinary object. `wide-record-runs.ts` knew only the
second question. It also looked for assignments only in the function's outermost list, but a function that may collect
when it ends has its body in a block.

`tsc` is such a program. Its `Node`, `Symbol` and `Type` wrote every field by itself. The fixed places of wide records go to
the keys of these constructors first, so that without them they went to names such as `set`, `writable` and `prototype`.

## Implementation Plan

- `RunReader.assignment` in `src/backend/wasmgc/program/wide-record-runs.ts` finds the branch for an ordinary object behind
  one or both type tests (`ordinaryArm`). A run remembers the test for proxies.
- `fillRecords` asks that question once in front of the filler. A proxy takes the single assignments.
- `findRun` also looks into a block at the top of a function. `fillRecords` uses `withReplacedRows` for lists in lists.

## Acceptance criteria

- Constructors have their filler beside a proxy, and every row of #9597 holds there too, with proxies as receivers and as
  prototypes.
- Code quality: one reader for both forms of an assignment.

## Result

A constructor with ten fields, native, linear memory: 154 to 158 ns per object before, 54 to 55 ns now; 48 to 51 ns in
the same program without a proxy (2027-01-01, three runs each).
