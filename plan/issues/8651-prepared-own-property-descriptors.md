---
id: 8651
title: "Prepared IR path: Object.getOwnPropertyDescriptors (ES2017 §19.1.2.9)"
status: done
assignee: ttraenkler/session-g
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8005, 8157, 8644, 8370, 8507]
loc-budget-allow:
  # 2026-12-22 (#8651): +1 line, the static's row in the list of held statics.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8651 — `Object.getOwnPropertyDescriptors` on the Prepared path

## Problem

`Object.getOwnPropertyDescriptors(o)` stops the program on the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone).
`temporalHelpers.js`, a harness file, calls it in two of its functions.

## Implementation Plan

- `src/ir/program/own-key-loop.ts`, new: `forEachKey`, the loop over a realm array of keys (#8005), and
  `ownPropertyDescriptors`, which is that loop with [[GetOwnProperty]] and CreateDataProperty. It uses `ownKeyList`,
  `elementAt` and `indexLoop`; no new realm contract. JSON.stringify's own copy of the loop is folded into it. PRs 8429
  and 8514 write the same loop for `Object.assign`, `values` and `entries` and can take it from here.
- `ordinaryObjectStatic`: a `case` beside `getOwnPropertyDescriptor`, with ToObject as `getOwnPropertyNames` has it.
- `source-plain-objects.ts`: the static makes a realm array (its key list) and reads descriptors.
- Stacked on #8644, which makes the list of a typed array's keys stop by name instead of answering an empty one.

### Acceptance criteria

- The test262 files that name the function: more pass, none lost.
- Correctness: programs agree with node for data and accessor properties, Symbol keys, strings, arrays, functions,
  classes and arguments objects, called directly and through a value.
- Code quality: one loop over a list of own keys, which JSON.stringify uses too; no copy of the descriptor or key-list steps.

## Result (2026-12-22)

26 test262 files name the function outside `intl402` and `staging`, six Temporal files included; both runs with the same
runner, `TEST262_COMPILER_PATH=ir`, standalone:

- main `aac49bcc`: 4 pass. With this change and #8644, on the same main: 13 pass, none lost. All 13 are in
  `built-ins/Object/getOwnPropertyDescriptors` (18 files).
- The five others there: three use a Proxy (two with an `ownKeys` trap), two overwrite `Object` or `Object.keys`.
- The six Temporal files stop earlier now, at a BigInt literal.

A program that names the function without calling it can stop where it answered before: without the static the realm
held all of `Object.prototype` for it, now only what the program uses. Smallest:
`if (x) Object.getOwnPropertyDescriptors({}); "toString" in {}`. `getOwnPropertyNames`, `keys` and `Reflect.ownKeys` do
the same on main. PR 8546 (`in` on what the realm leaves out) takes up that group.

Open: a Proxy as the argument, which no key list answers yet; objects whose key list the realm does not hold (typed
arrays, `Array.prototype`) stop, as in `Reflect.ownKeys`.
