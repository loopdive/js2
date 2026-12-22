---
id: 8434
title: "Prepared IR path: an object chosen by a conditional has no box"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8371]
---

# #8434 — `c ? { v: 1 } : { w: 2 }` as the dynamic value

## Problem

`function f(c) { return c ? { v: 1 } : { w: 2 }; }` is refused with "dynamic operation box of a non-primitive value".
from-ast lowers the conditional to an `if` whose arms are objects the realm made; `carrierKindOf`, the one answer to the
kind a value is boxed as, knows each arm but not the `if`. `Object.create(null)` has the same gap by itself.

14 files stop here (2026-12-22, census over the ES2025 list on main `a51e8bc45d` and over `built-ins/Iterator` with
#8371): the `this-plain-iterator.js` file of each iterator helper.

## Implementation Plan

1. `carrierKindOf` (`src/ir/program/dynamic-value-kinds.ts`) answers an `if` by its arms: the kind they share, the dynamic
   value where they differ, none where one of them has none (still refused by name).
2. The object creations it lists become one set, with `js.object.create-null` in it.

**Code quality.** One rule in the function that owns the question; no arm at the box or in from-ast.

## Acceptance criteria

- Conditionals over objects and `null`, nested and at the top level, agree with node.
- No pass lost on at least 300 related files.

## Result

2026-12-22, census (`--harness real`):

| Files | Before | After |
|---|---|---|
| The 14 files, on main `a51e8bc45d` | 14 compile errors | 14 fail: the helper they call is not on main yet |
| The 14 files, over #8397 `01d23274e3` | 14 compile errors | 11 pass, 3 fail (`chunks`, `windows`, `includes`: proposals the realm does not have) |
| 514 passing files over all editions | 425 pass, 89 negative tests skipped | the same, 0 lost |

**Limit.** Arms from-ast types differently (`c ? { v: 1 } : 7`) are refused there as before ("ternary branches have
different types"); the program compiles and the function aborts when it is called.
