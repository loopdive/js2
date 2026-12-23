---
id: 8106
title: "Standalone: five #3982 ReactDOM blocker programs miscompile on the default target"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: m
feasibility: medium
task_type: bugfix
area: codegen
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8103, 3982, 8089]
---

# #8106 — Standalone: #3982 ReactDOM blocker programs

Found by #8103. These `tests/issue-3982.test.ts` cases need no host value,
pass on the gc target and fail since #8089 made standalone the default
(main f8bd650f7c, Node 22 and Node 24):

| case | failure |
|---|---|
| constructs a runtime-selected local constructor value | throws `undefined` |
| shares a replaced nested dispatcher across CommonJS module objects | 0, expected 42 |
| calls a selected host builtin through a module-local alias (`Math.clz32`) | throws `undefined` |
| preserves object fields through an aliased Object.assign call | 0, expected 1 |
| keeps a numeric local dynamic when it is reused for an object payload | 0, expected 1 |

They are `it.fails` in that file now.

## Implementation Plan

To be written by whoever picks it up (one cause per case; the two
`Object.assign` alias cases likely share one). Acceptance: flip each case
back to `it`.
