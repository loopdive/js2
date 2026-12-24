---
id: 8957
title: "IR Prepared: Reflect.ownKeys of Atomics, WeakRef and FinalizationRegistry"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
language_feature: Reflect.ownKeys
goal: ir-full-coverage
sprint: current
related: [8547, 8540, 8570, 8804]
---

# #8957 — own keys of Atomics, WeakRef and FinalizationRegistry

## Problem (measured)

`Reflect.ownKeys(Atomics)` aborts at run time ("unmodelled:%Atomics%"), and so do `WeakRef`, `FinalizationRegistry` and
their prototypes. Node's and Deno's `primordials.js` copy the properties of each by such a list. Both files compile whole
on the Prepared path since #8806, #8213 and #8885, and stop here when they run.

#8547 left these out because they had no catalog row then. They have one since #8540 and #8570.

## Implementation Plan

`src/runtime/contracts/realm-unlisted-members.ts` is the one list of complete rows: add the five rows, and the two
members of `Atomics` the catalog does not have (`pause`, `waitAsync`), whose call aborts like every member there.
Nothing else changes. The catalog test of #8547 compares each row with the engine and reports a key listed twice, so it
fails if the catalog later gains one of the two members and this list keeps it.

Not here: `SharedArrayBuffer`, whose prototype lacks `grow`, `growable` and `maxByteLength` (issue 8929 adds them).

## Acceptance

The key lists and descriptors equal Node's; programs that list no keys keep their bytes.

## Result

- `Reflect.ownKeys` and the descriptors of the five equal Node 22's, but for `Atomics.pause`, which Node 22 lacks.
- The 805 rows of `scripts/prepared-byte-identity.mts` are the same as main's.
- Node's `primordials.js` (24.24.0, in the wrapper Node puts around it) passes these lists and stops next at
  `globalThis["Iterator"]`, which the realm does not hold.
- The catalog test of #8547 failed on main (it did not know the wrapper of `Iterator.from` and the keyed promise
  combinators); it passes again.
