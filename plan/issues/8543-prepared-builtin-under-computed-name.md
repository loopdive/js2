---
id: 8543
title: "Prepared IR path: call a built-in read under a computed name"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: built-in-functions
goal: ir-full-coverage
sprint: current
depends_on: [8511]
related: [7557, 8501]
---

# #8543 — call a built-in read under a computed name

## Problem

`Math["flo" + "or"](1.5)`, `[1.5].map(Math["ce" + "il"])` and a loop over `Object.getOwnPropertyNames(Math)` that calls
`Math[names[i]](1.5)` end in the named abort of #8511. Node runs them. Found by the review of #8511 on 2026-12-22.

`ProgramObjects.methodValues` holds the names the source spells, as a property or a string, and a call through a value
answers only the built-ins of those names (`heldAsValue`, `dynamic-prototype-methods.ts`).

## Implementation Plan

1. **Bound it.** Reserving every Math method for any computed read would cost bytes in most programs with `o[k]`. The
   survey (`src/ir/objects/source-plain-objects.ts`) adds an object's method names only where that object may be the
   receiver of a computed read: `Math[k]` itself, or `Math` read as a value other than as `Math.name`.
2. **Measure first**, on programs of real code: how many have such a read, and what the added code costs them. 14 held
   methods cost 4,097 bytes in #8511's review. Without a use outside test262, leave the limit.
3. The same rule then serves `JSON`, `Reflect` and `console`, whose rows are in the same table (`REALM_OBJECT_ROWS`).

**Acceptance.** The three programs above agree with Node; a program that never uses such an object as a value keeps its
bytes. Quality: one rule in the survey, no branch per object.
