---
id: 8704
title: "Prepared self-checks: three quarters of the time goes to thrown slot probes"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir, testing
goal: ci-hardening
related: [7380, 8615, 8657]
---

# #8704: Prepared self-checks: three quarters of the time goes to thrown slot probes

## Problem

A Prepared compile with the self-checks on (`JS2WASM_VALIDATE_PREPARED=1`, so every root test, the pre-push hook and the
queue) takes 7 to 9 times as long as one without them.

CPU profile of `built-ins/TypedArray/prototype/reverse/name.js` with the checks on, 2026-12-23, head 63b14ccb (PR 8620),
Node 25.9, one compile of 220 s:

| Function                                                | own time |
| ------------------------------------------------------- | -------- |
| `hasNativeCollectionState` (`src/ir/program/data.ts`)   | 41.1 %   |
| `hasCollectionSlot` (`src/ir/analysis/alloc-registry.ts`) | 27.6 % |
| `hasDateSlot` (same file)                               | 6.5 %    |

They ask of every object the checks walk whether it is a Map, Set, WeakMap, WeakSet or Date behind a forged prototype.
They do so by calling a native method that throws on an object without the slot: up to five thrown errors per object,
about 10 microseconds (17 on Node 25).

## Implementation Plan

- One module, `src/shared/contracts/native-slots.ts`, answers both questions and replaces both copies of the probes and
  the `WeakMap` cache of one of them.
- It asks Node's `util.types` (`isMap`, `isSet`, `isWeakMap`, `isWeakSet`, `isDate`), which throws nothing. The four
  collection tests take 0.02 microseconds per object instead of 10 (loop over 200,000 fresh records and arrays, Node
  22.24; the reviewer measured 0.2 to 0.6 against 23 to 26 in short loops on a loaded box). It is reached through `process.getBuiltinModule`, as `src/env.ts` does; the foundation layer
  imports nothing outside itself, and this is no import.
- Without that function (a browser, Node before 20.16, 21, 22.0 to 22.2) the thrown probes stay. They are slower there
  than before in `data.ts`, which had a cache and skipped arrays. That needs the checks on without Node's function, which
  none of our runs does.
- `check:compiler-boundaries` reads the type `typeof import("node:util")` as an import, so the five functions have a
  local type.
- No check is removed or weakened. With the switch off nothing changes.

Acceptance:

- Both ways give the same answers for the five kinds with their own, an erased or a foreign-realm prototype, and for
  objects that only look like one, a proxy among them (`tests/issue-8704-native-slots.test.ts`).
- The existing forged-input tests (`issue-7380-audit-flag`, `issue-3518-native-authentication-performance`) pass
  unchanged.
- The proving programs give the same outcome with the checks on.

## Result

2026-12-23, main c76c8077 against this change, checks on.

- 805 proving programs: same outcome for each (748 binaries, 29 refusals, 28 errors: 27 name the removed target `gc`).
- Test262 file `addition/S11.6.1_A1.js`, base 63b14ccb, Node 25.9, 3 rounds on a partly busy box: 16.0 s before, 3.9 s
  after, 1.8 s with the checks off. Same bytes.
- Test262 file `TypedArray/prototype/reverse/name.js`, same base, one run each under the profiler: 220 s before, 51 s
  after.
- `tests/issue-7579-array-literals.test.ts`, Node 22.24, one run each on a busy box: 330 s before, 165 s after. Two of its
  tests ("refuses JSON", "refuses bind") fail on main as well.
