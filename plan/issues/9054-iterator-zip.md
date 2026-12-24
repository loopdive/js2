---
id: 9054
title: "Iterator.zip and Iterator.zipKeyed on the Prepared path"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
depends_on: [8961, 9039]
related: [8361, 8371]
---

# `Iterator.zip` and `Iterator.zipKeyed` on the Prepared path

The realm's `%Iterator%` has `from` and `concat`. test262 also has the statics of the joint iteration proposal, `zip` and
`zipKeyed`: 82 files, all failing on main `a55b4a82d5` (2026-12-24).

## Implementation Plan

Both answer an iterator helper object, so they become two more of its kinds (`HELPER_OBJECT_KINDS`), like `concat`.

- **The call** (`src/ir/program/dynamic-iterator-zip.ts`, new): the options, the iterators and the padding. The two statics
  differ in how they walk their input and read the padding, which is one table row each (`Inputs`).
- **The steps** (`dynamic-zipped-iterators.ts`, new): one `next` over all iterators, by the mode, and the close of all.
  The open iterators are one realm array with `null` where one is done, closed or running. So IteratorCloseAll and the
  proposal's list `openIters` need no second list, and an iterator that threw is never closed.
- **The helper object** (`dynamic-lazy-iterators.ts`): what `return` closes was the iterator below, but for `concat`; it
  becomes a table by kind (`SOURCE_CLOSES`).
- **Reused**: `flattenable`, `forEachIterated`, `forEachEnumerableOwn` (from the keyed Promise combinators), `openedPair`.
  `listLength` comes out of `concat`, `isText` out of `windows`.

Acceptance: the 82 files pass; no file of `built-ins/Iterator` is lost; programs without the two names keep their bytes.

## Result

RESULT
