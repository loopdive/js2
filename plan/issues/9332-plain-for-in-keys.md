---
id: 9332
title: "for-in over an ordinary object walks its whole prototype chain with a list of seen keys"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: performance
area: runtime
language_feature: for-in
goal: performance
related: [9124, 9153, 7377, 8045, 8150]
---
# #9332 — for-in over an ordinary object walks its whole prototype chain with a list of seen keys

## Problem

`js.object.for-in-keys` reads the key list of every object on the chain, sorts each, reads every key's descriptor and
keeps a list of the keys seen. For `{ a: 1, b: 2, c: 3 }` nearly all of that is about `Object.prototype`, whose names are
not enumerable. A profile of the sample calls of the npm corpus (Prepared path, WasmGC, main 93452ab2b, 2026-12-25)
shows 64 % of `extend`, 58 % of `classnames`, 48 % of `dequal`, 23 % of `clsx` in the own-key list of this walk.

## Implementation Plan

Where the walked object is an ordinary one and no object on its chain has an enumerable property, the answer is its own
enumerable names in creation order: nothing inherited can be listed, and nothing listed can be hidden.

- New `src/runtime/wasmgc/values/plain-for-in-keys.ts`, in front of the walk of `own-key-walk-bodies.ts`. It checks the
  chain by the enumerable flags in the property tables, then puts each own name at the number it was created by and
  closes the gaps. It leaves everything else to the general walk: exotic objects, String wrappers, the global object, an
  own array index, a module namespace (listing its names reads its bindings, which may throw), an unresolved prototype
  link, and an object with few names among many numbers.
- Reused: `guardOrdinaryObject` and the prototype walk of `fresh-ordinary-record-body.ts` (now `eachOrdinaryParent`, for
  both users), and `scanLivePropertyEntries`.
- The bodies are neutral, so WasmGC and linear memory get the same change.

Acceptance: the same keys as the JS engine on both backends for every receiver of the test file; no second copy of the
receiver test.

## Result

One for-in, wasm-opt -O4, Node 22, 4-core cloud machine, 2026-12-25, main 36e68408b (nanoseconds, before and after):

| Object | WasmGC | Linear |
| --- | --- | --- |
| no keys | 286, 36 | 296, 31 |
| three names | 592, 58 | 604, 58 |
| an instance of a class | 577, 50 | 549, 50 |
| 1,000 names | 264,000, 33,000 | 248,000, 31,000 |
| a prototype with an enumerable name | 730, 807 | 681, 677 |
| array indices | 631, 795 | 625, 640 |

The last two still take the general walk, after a check that did not pay.

npm sample calls, WasmGC, times faster: `extend` 3.5 to 4.8, `dequal` 3.0, `classnames` 2.7, `clsx` 1.6.

A review with fresh context found that a module namespace took the fast path and no longer threw for a binding before its
declaration. Fixed, with a test. The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
