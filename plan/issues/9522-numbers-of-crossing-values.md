---
id: 9522
title: "Giving a crossing value its number costs a tenth of a Shopify Function"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: value-bridge
goal: performance
related: [9447, 9463, 9314, 9352]
origin: "#9463, left open: what the boundary does for each value"
---

# #9522 — Giving a crossing value its number costs a tenth of a Shopify Function

## Problem

A value that crosses between JavaScript (or Shopify's adapter) and a compiled
program gets a number, its place in a table.

- For each value the table asked what kind it is and, for an object, whether it
  is known, even where the helper had just made it: `{}`, a number, a text.
- Its length was read and `push` called for each value.
- `kind` asked a plain object first whether it is an array, a map, a date and so
  on. Each question is a search of its own.

Found on the way: since #9314 a program on linear memory hands its texts over in
its memory. `examples/edge-workloads/shopify/adapter.wat` still called the
helpers from before, so the linked linear Shopify Functions no longer started, and
the last test of `tests/issue-9447-edge-workloads.test.ts` failed on main.

## Implementation Plan

1. `src/value-bridge-handles.ts`: the table counts its values itself (`kept`). Its
   one function becomes three: `keep_primitive`, `keep_object` and `keep`, which
   asks and calls the other two.
2. `src/value-bridge-helpers.ts`: a helper says what it makes (`made`), and its
   exported form calls the matching one.
3. `kind` asks first whether the prototype is `Object.prototype`.
4. `examples/edge-workloads/shopify/memory-texts.wat`: the four text calls of the
   adapter on top of the program's memory. `build.mts` merges it before the
   adapter, from a list for each target.

Code quality: no second table and no second adapter. The scope of a call on linear
memory (#9352) tests the counter alone instead of two states of the table.
Correctness: `tests/issue-9522-numbers-of-crossing-values.test.ts` checks kinds,
identity in both directions and repeated calls on both backends.

## Result

Shopify's function-runner, main d2ee0c1967 with the repaired adapter before and
after, 2026-12-25. Every answer equals Node's.

| Million instructions | WasmGC before | after | linear memory before | after |
| --- | --- | --- | --- | --- |
| volume-discount, 10 lines | 1.66 | 1.51 | 2.33 | 2.08 |
| volume-discount, 200 lines | 24.9 | 22.2 | 41.1 | 36.7 |
| cart-validation, 10 lines | 1.18 | 1.08 | 1.21 | 1.05 |
| cart-validation, 200 lines | 14.6 | 13.2 | 20.1 | 17.8 |

Called from JavaScript in V8, cart-validation with 50 lines takes 645 instead of
710 microseconds on WasmGC and 507 instead of 549 on linear memory (best of 12
rounds in turns). The modules are 0.1 to 0.4 kB smaller.

## Left open

- A program on linear memory takes 16.5 MB, more than Shopify's 10 MiB.
