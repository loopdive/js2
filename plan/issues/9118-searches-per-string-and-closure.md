---
id: 9118
title: "Prepared IR path: the physical plan searches whole lists for every string operation and closure"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: compile-time
goal: node-compatibility
sprint: current
parent: 9038
related: [8962, 9009]
---

# #9118 — searches per string operation and per closure

## Problem

A program with Node's own `stream` (30,900 lines) did not finish compiling in 35 minutes. A profile of the running compiler
names steps that search a whole list once per string operation, string literal or closure of the program (as in #8962):

| Step | Search |
| --- | --- |
| `nativeStringOutputAbiBindings` | every ABI entry, for each concatenation |
| `declarationForRole` | every declaration of the recipe, for each string literal; written twice |
| `nativeStringSetup` | every binding, for each new ABI entry |
| `missingIntrinsicMaterialization` | every native binding, for each intrinsic |
| `resolveSourceEntries` | every function, for each closure, five times per program |
| `resolveNativeSourceClosureShape` | every shape, and every signature for each of them, for each closure |
| `resolveNativeSourceClosure` | every signature, for each value of a closure type |
| `bindNativeSourceClosureUnits` | every function, shape and bound unit, for each closure |
| `dependencies` of the built-in functions and of the object realm | every signature and metadata row, for each built-in, at each use of the pack |

## Implementation Plan

Each search becomes a lookup in an index built once; the row found stays the same.

- `native-string-output-abi.ts`, `native-primitive-boundary-abi.ts`: the existing `abiEntryIndex` (#8962), which
  moves to `src/shared/contracts/` so that the backend's use of it adds no import cycle.
- `declarationForRole`: one function in `native-primitive-boundary-abi.ts` over an index of the recipe's frozen list; the
  copy in `program-physical-plan.ts` goes.
- `program-physical-plan.ts`: `nativeStringSetup` keeps the first binding of each entry instead of its key; the keys of the
  native functions are collected once.
- `native-source-closures.ts`: the pack's private `Owner` holds, by signature, the issued wrapper and the shapes. Both
  resolvers read it, and `signatureKey` of the requirements replaces the spelled-out keys.
- `native-source-closure-callables.ts`, `program-native-invocation.ts`: functions, shapes and bound units by id. The
  comparison of a bound association with a fresh one was written twice and is now one function.
- `native-closures.ts`: `nativeClosureBindings` gives a pack's bindings by the ids of its requests. The realm's own
  checks of its 2,200 built-ins ask it, a seventh of the time a small program on a compiled library takes (#8635).
- `nativeStringOutputAbiBindings` and the intrinsics ask `declarationForRole` too, instead of a filter of their own.

## Acceptance criteria

- The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes.
- `tests/issue-9118-physical-plan-lookups.test.ts`: the index finds the one declaration of a role and refuses a missing or a
  doubled one, and sees a change in a list that is still open.
- Quality: no second index beside `abiEntryIndex`; one function finds a declaration by its role, one index a
  closure's signature and shape.

## Result (2026-12-24, main c93f720467)

- `scripts/prepared-byte-identity.mts`: all 805 programs compile to the same bytes as on main.
- No measurable gain at 15,757 lines: 568 s with the first six lookups, 550 s and 625 s without, on a machine shared with
  other work. The searches grow with the square of the program, so they weigh at the size that did not finish
  (30,900 lines); that program needs more than 9.5 GB and was not measured to the end.
- What is left is spread out. In the profile of the 568 s, garbage collection takes 24 %, and no function of the compiler
  more than 5 % of its own time. A larger young generation (`--max-semi-space-size=128`) compiles 4,380 lines in 161 s instead of 183 s (one
  run each, side by side). The remedy for size is compiling the library once and linking it (#9038).
- Still growing faster than the program, 2 % each: `symbolReads` walks a source once per class, `collectOuterWrites` the
  enclosing body once per closure.
