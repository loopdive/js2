---
id: 9011
title: "Prepared IR path: Object.getOwnPropertyNames of the global object"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: globals
goal: node-compatibility
sprint: current
parent: 8802
related: [7609, 8213, 8957]
---

# #9011 — the own names of the global object

## Problem

`Object.getOwnPropertyNames(globalThis)` was a run-time abort. Node's `internal/util/inspect` asks for it when it loads,
to know the names of the built-in constructors, so `util` stopped there (measured 2026-12-24 with Node's whole `util`
program). `for (k in globalThis)` worked: the realm has a table of the global keys, and stores what a program adds.

## Implementation Plan

- `global-key-bodies.ts`: a walk over every key of the table (`eachRealmGlobalKey`) beside the one over the enumerable
  ones, which it shares its body with.
- `own-key-walk-bodies.ts`: `eachGlobalObjectName`: the table's names that are present, the script's declarations, then
  the stored keys that the table does not hold. The for-in and the names share the filter of the stored keys.
- `realm-array-bodies.ts`: the list of own string keys uses it where the object is the global object.
- `native-realm-requirements.ts`: the global object is no partial row for a use that asks for names only.

Acceptance:

- Names and uniqueness agree with node; a program that does not ask compiles to the
  same bytes.
- Code quality: one walk per question over the one table, no second list of global names.

## Limits

- The order of the built-in names is the table's; `NaN`, `Infinity` and `undefined` come after the script's
  declarations. The specification leaves the order of the built-ins open.
- `Reflect.ownKeys` and `Object.getOwnPropertySymbols` of the global object stay the run-time abort, and so do
  the names of a global object with an array index as a key.
