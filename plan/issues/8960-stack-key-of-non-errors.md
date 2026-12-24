---
id: 8960
title: "A run-time key named `stack` stops only where the receiver may be an error"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: property-access
goal: standalone-mode
related: [7692, 8686, 7905]
---

# #8960 — A run-time key named `stack` stops only where the receiver may be an error

## Problem

V8 gives every error an own property `stack`, which the realm lacks unless the program spells the key. So a read, write
or delete with a key computed at run time stops at the run-time abort where the key is `"stack"` (#7692). It did so for
every receiver:

```js
var table = {}, k = ["sta", "ck"].join("");
table[k]; // aborted, node gives undefined
```

Octane's typescript looks up every word of its input in such a table, and its input has a variable `stack`.

## Implementation Plan

- `buildSourceObjectUnheldDefinition` (`source-object-bodies.ts`) tests the key at each object of the chain that has the
  brand of an error, as it does for the members of a held object: at the receiver itself for a read, a write and a
  delete, past it for a read and a write: `stack` is an accessor in V8, so a write through an object made from an error
  creates no property of its own. A property the program wrote there answers first.
- `UnheldKeys.anyReceiver` becomes `error`.
- The test for a branded object exists for buffers (`isBranded`). It moves to `ordinary-object-descriptor-common.ts` as
  `isBrandedObject`, and both use it.
- Quality criterion: no second brand test, no new pass or feature.

## Result

- Octane's typescript runs on the Prepared path and passes its own check (checksum and parse errors): 4.1 s for the first
  run, where node 22.24 takes 0.30 s for a warm one (one measurement each, shared 4-core box, 2026-12-24).
- `tests/issue-7692-computed-key-absent.test.ts` has a row for tables, arrays, functions and `Error.prototype`, one for
  an error whose `stack` the program wrote, and two that still abort: a read and a write through an object made from
  an error.
- Known gap: `Reflect.set(target, k, v, error)` with an error as the separate receiver answers `true`, node `false`. Only
  the target's chain is asked, as for every member the realm left out.
- A string or number receiver with a run-time key that names no index still stops at an abort of its own.
