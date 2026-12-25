---
id: 9331
title: "RegExp: a repeat above 1000 compiles, the limit counts what a pattern expands to"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9149]
assignee: "ttraenkler/npm-corpus"
---

# js-yaml's `/^[\s\S]{1025}/u` was refused

A bounded repeat is expanded to copies, and a bound above 1000 was refused, whatever the atom. Nested repeats were not
counted together, so `(?:a{1000}){1000}` was taken and would have made a million copies.

## Implementation Plan

- `src/regexp-compiler/compile.ts`: `MAX_EXPANSION` replaces the limit per bound. It counts the copies of a whole pattern
  and its instructions. The number is what one function that makes the table of the pattern may hold in V8 (#8969).
- `MAX_SCRATCH_SLOTS` limits repeats of an atom that can match nothing: the matcher copies the slots for each state it
  returns to, so `/^(?:x?){0,60000}$/` would take all memory.
- The compiler that a program carries for patterns made at run time keeps its limit of 1000
  (`src/runtime/wasmgc/values/regexp-pattern-compiler/env.ts`). So `matchAll` or `new RegExp(r)` of a literal beyond
  it ends the program by name.

Acceptance: `tests/issue-7409-regexp-open-repeat-cap.test.ts`, whose row for `x{1001,}` is now an answer, not a refusal.
Code quality: one counter in place of the check of each bound.
