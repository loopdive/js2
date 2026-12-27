---
id: 10035
title: "A program can have any number of struct literals with equal fields"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: object-literals
goal: ir-full-coverage
related: [8948, 9151, 9433, 9508]
---

# #10035 — Any number of struct literals with equal fields

## Problem

About 100 calls `o.p({ a: …, b: … })` in one program gave an invalid module: "subtyping depth is greater than allowed".
So did 80 constructors with equal fields, each behind an `instanceof`.

## Cause

Wasm compares types by structure, and a struct has to be told from its twins, which have equal fields and one parent.
`twinDepths` (#8948) made the second twin extend a copy of the parent, the third a copy of that copy. An engine takes 63
parents in a row.

## Implementation Plan

In `program-sealed-classes.ts`:

- Where there are twins, one struct type stands before the classes and refers to the last of them. The type section then
  has all of them in one recursive group (`planPhysicalTypeSection`), and no two members of a group are the same type.
- The copies of parents, their count, the index arithmetic for them and the walk over them in
  `prepared-provider-census.ts` are removed. A program without twins has the same
  types as before.
- **Quality:** one mechanism for all programs with twins, not a second one beyond a limit; the module gets shorter.

## Result

`tests/issue-10035-many-alike-structs.test.ts` has 80 twins: literals at calls, literals read where any of them can be,
and constructors behind `instanceof`. The first three rows gave an invalid module before.

Speed guard against main, 2026-12-27: Acorn (both backends) and splay compile to the same code; crypto, richards,
deltablue, raytrace and navier-stokes stay within 2 %.
