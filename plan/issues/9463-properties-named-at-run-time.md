---
id: 9463
title: "Creating a property whose name is made at run time takes the long way"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: objects
goal: performance
related: [9447, 9448, 9300]
origin: "#9447: a third of the instructions of both Shopify Functions set properties by a name known only at run time"
---

# #9463 — Creating a property whose name is made at run time takes the long way

## Problem

`object[name] = value` has a short proof that no prototype knows the
name (`ordinary-set-absent-chain.ts`). It needs a name that keeps its hash. A
literal does, a string that the program makes often does not:

- a text filled unit by unit, such as every property name that crosses the
  boundary (#9300), is a flat string without a place for its hash;
- so is a slice of a text.

For these names each store hashes the name several times and asks every prototype
in full. Even with a hash, the proof ended in the general definition of a
property, which searches the object a second time.

## Implementation Plan

1. `string-char-code-bodies.ts`: the unit buffer makes a string with a place for
   the hash, through the constructor that literals use (`wrapNativeWtf16String`).
2. `ordinary-set-absent-chain.ts`: a flat name gets such a place on its first own
   miss. The object keeps this string as its key.
3. The same file: once no prototype knows the name, the property goes straight
   into the table, through the insertion that descriptors use
   (`buildOrdinaryObjectNewDataEntry`). The proof already requires an ordinary
   object without flags, so it is extensible and no array.

Code quality: no new mechanism; both constructors and the insertion are reused.
Correctness: `tests/issue-9463-runtime-key-store.test.ts` compares setters,
read-only properties and closed objects, attributes, order and growth with Node on
both backends.

## Result

`examples/edge-workloads/bench.mts` with Shopify's function-runner, main
79b924c8b0 before and after, 2026-12-25. Every answer equals Node's.

| Million instructions | WasmGC before | after | linear memory before | after |
| --- | --- | --- | --- | --- |
| volume-discount, 10 lines | 1.92 | 1.73 | 2.79 | 2.47 |
| volume-discount, 200 lines | 29.9 | 26.3 | 49.6 | 43.4 |
| cart-validation, 10 lines | 1.36 | 1.17 | 1.64 | 1.31 |
| cart-validation, 200 lines | 18.5 | 14.8 | 28.0 | 21.7 |

In V8, an object filled with ten names cut out of a text takes 2.2 instead of
2.9 microseconds on WasmGC and 1.8 instead of 2.3 on linear memory (best rounds). Octane and Acorn are unchanged
(`pnpm run check:speed`, every program within 1 %).

Review with fresh context: no fault in 41 probes against Node and the base. Its
quality findings are fixed: one helper `withPlaceForHash` serves this store and
the split of strings, and the test covers typed arrays and other receivers. One
is accepted: a store that a setter answers makes the place for the hash too, once
for each piece of text; the full lookup after it then uses that hash.

## Left open

- `JSON.parse` makes its keys without a place for the hash. An object takes one on the first
  store, so only the copy is left.
- What the boundary does for each value: how it tells kinds of values apart and
  counts them. A change is measured and waits for PR 9279, which rewrites the
  same lines.
