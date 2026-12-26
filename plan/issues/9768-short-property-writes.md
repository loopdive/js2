---
id: 9768
title: "Prepared path: a property write spells out every receiver's error at each place"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [9600, 8090, 8853]
---

# #9768 — One function for the writes off a receiver that is no ordinary object

## Problem

Compile time follows the size of the IR. Counted by operation (branch of #9600, 2026-12-26, Acorn 8.15 as one module),
the 909 writes to a constant key (`this.pos = x`) become 70,705 of 177,840 instructions, 40 %. Nearly every write is 79
instructions long, of which the write to an ordinary object is ten. The rest tests for and answers a string, a number, a
boolean, a BigInt, `undefined` and `null`, each with a TypeError of its own.

## Implementation Plan

- `src/ir/program/dynamic-member-writes.ts` takes the write of a constant key out of `dynamic-member-access.ts`, which was
  at its size limit. A site keeps the [[Set]] of an ordinary object and calls a shared function for any other receiver:
  one for strict and one for sloppy code, with the key as a parameter (`SHARED_NAMED_WRITE`, beside the shared accesses by
  a computed key).
- The function's body is the site's own chain (`writeAccess`), so there is one algorithm. A name that a string or a
  function has a property of its own by (`length`, an index, `arguments`) keeps its chain at the site.
- It replaces the shared writes per name of #9600 and the common [[Set]] of objects and functions of #8090.
- Quality: `ordinaryOr` is the one place that asks for an ordinary object, for reads and writes.

Acceptance: node's answers for every kind of receiver; Acorn's IR at least a quarter smaller; Octane and Acorn no slower.

## Result (2026-12-26)

Four cores, Node 24, against the branch of #9600:

| | before | after |
| --- | --- | --- |
| Acorn, IR instructions | 178,519 | 119,077 |
| Acorn, compile | 28.5 s | 23.7 s |
| hono bundle (44 KB), IR instructions | 286,461 | 276,310 |
| hono bundle, compile | 41.2 s | 39.0 s |

Both compilers ran beside another compile, so the times compare with each other only. `check:speed`: Acorn (WasmGC, Linear),
crypto, richards, deltablue, raytrace and navier-stokes within 3 %, splay no slower.
