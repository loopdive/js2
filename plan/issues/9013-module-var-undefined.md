---
id: 9013
title: "A module may declare `var undefined;`"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: var
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES5
related: [8660, 8906]
assignee: "ttraenkler/npm-corpus"
origin: "npm corpus (#8906): `is-regex`, `qs`"
---

# #9013 — `var undefined;` in a module

## Problem

Libraries declare `var undefined;` so that no script can change the value for them (`is-regex` and `qs` get it
through `get-intrinsic`). In a Script the declaration names the global's constant. In a module it is a binding of its
own, for which the Prepared path had no storage, so the program refused.

## Implementation Plan

- `immutableBindingOf` (`const-binding-writes.ts`) already answers "global constant" for a Script's `var undefined`.
  It now answers the same for a module whose `undefined` nothing writes (`keepsUndefined`), by the write census the
  file has. Storage, reads and `typeof` ask that one predicate, so nothing else changes.

### Acceptance

- Reads, `typeof`, comparisons and a nested function's reads agree with node.
- An inner `undefined` of a function (a parameter) stays a binding of its own.

## Not covered

- A module that writes `undefined`, also an inner binding of that name (the census is by name), keeps its refusal.
