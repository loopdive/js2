---
id: 8957
title: "IR Prepared: Reflect.ownKeys of WeakRef and FinalizationRegistry"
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

# #8957 — own keys of WeakRef and FinalizationRegistry

## Problem (measured)

`Reflect.ownKeys(WeakRef)` aborts at run time ("unmodelled:%WeakRef%"), and so do `FinalizationRegistry` and the two
prototypes. Node's and Deno's `primordials.js` copy the properties of each by such a list. Both files compile whole on
the Prepared path since #8806, #8213 and #8885, and stop at these lists and that of `Atomics` when they run.

#8547 left these out because they had no catalog row then. They have one since #8570.

## Implementation Plan

`src/runtime/contracts/realm-unlisted-members.ts` is the one list of complete rows: add the two constructors. Nothing
else changes.

Not here:

- `Atomics`, whose row (#8540) lacks `pause` and `waitAsync`. Listing them without an algorithm was tried: a program that
  lists some object's keys and calls `Atomics.pause?.()` runs on main and aborted then. Issue 8846 adds both
  functions; after it, `"%Atomics%"` in `COMPLETE_ROW_IDS` is enough.
- `SharedArrayBuffer`, whose prototype lacks `grow`, `growable` and `maxByteLength` (issue 8929 adds them).

## Acceptance

The key lists and descriptors equal Node's; programs that list no keys keep their bytes.

## Result

- `Reflect.ownKeys` and the descriptors of the four objects equal Node 22's.
- The 805 rows of `scripts/prepared-byte-identity.mts` are the same as main's.
- With `Atomics` left aside, Node's `primordials.js` (24.24.0, in the wrapper Node puts around it) stops next at
  `globalThis["Iterator"]`, which the realm does not hold.
- Test: `tests/issue-8547-prepared-own-keys-of-builtins.test.ts`, whose catalog check failed on main (it
  did not know the wrapper of `Iterator.from`, the keyed promise combinators and `Atomics.pause`); it passes again.
- An independent review compared about 40 programs with Node and main. The regression with `Atomics` it found is why
  that part is out.
