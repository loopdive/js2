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
related: [8005, 8157, 8644, 8370, 8507, 8669]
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
- `source-plain-objects.ts`: the static makes a realm array (its key list), reads descriptors and lists every own key
  (`listsOwnKeys`, #8547).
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

A program that names the function without calling it can stop where it answered before, for example
`if (x) Object.getOwnPropertyDescriptors({}); "toString" in {}`. While the static was unavailable, naming it made the
realm hold all of `Object.prototype`. `"toString" in {}` stops on main without it, and beside `Object.keys` too: #8669.

Open: a Proxy as the argument, whose traps no key list runs yet: it stops by name. A string that is not a literal, or a
literal in a program with computed reads, stops as it does in `getOwnPropertyNames` (#8399). Also open: objects whose key list the realm does not hold (typed
arrays) stop, as in `Reflect.ownKeys`.

### After the merge with main (2026-12-23)

Main completes the built-ins' rows for a program that lists own keys (#8547). The static's own-key list reaches that
too, so `Array.prototype` answers. `Object.prototype`, `Function.prototype` and `"caller" in descriptors` still stopped,
because only a read of `Reflect.ownKeys` set `listsOwnKeys`. The static sets it now, called or read by name; the answers
agree with node. It costs about 11 kB in a small program (86.7 to 98.0 kB for an arrow function's descriptors).
The 18 files of `built-ins/Object/getOwnPropertyDescriptors`: 13 pass with and without the flag.
Reached only through an escaping `Object` (`var O = Object`), the static leaves the flag off, so that programs in which
`Object` merely escapes do not change; `Object.prototype` and `Function.prototype` stop by name there.
