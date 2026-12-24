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
loc-budget-allow:
  # 2026-12-24: the two ids at the end of the append-only selector list, and their import.
  - src/runtime/contracts/native-realm-catalog.ts
---

# `Iterator.zip` and `Iterator.zipKeyed` on the Prepared path

The realm's `%Iterator%` has `from` and `concat`. test262 also has the statics of the joint iteration proposal, `zip` and
`zipKeyed`: 82 files, all failing on main `a55b4a82d5` (2026-12-24).

## Implementation Plan

Both answer an iterator helper object, so they become two more of its kinds (`HELPER_OBJECT_KINDS`), like `concat`.

- **The call** (`src/ir/program/dynamic-iterator-zip.ts`, new): the options, the iterators and the padding. The two statics
  differ in how they walk their input and its padding, and in the keys `zipKeyed` holds: one `Inputs` each.
- **The steps** (`dynamic-zipped-iterators.ts`, new): one `next` over all iterators, by the mode, and the close of all.
  The open iterators are one realm array with `null` where one is done, closed or running. So IteratorCloseAll and the
  proposal's list `openIters` need no second list, and an iterator that threw is never closed.
- **The helper object** (`dynamic-lazy-iterators.ts`): what `return` closes was the iterator below, but for `concat`; it
  becomes a table by kind (`SOURCE_CLOSES`).
- **Reused**: `flattenable`, `forEachIterated`, `forEachEnumerableOwn` (from the keyed Promise combinators), `openedPair`.
  `listLength` comes out of `concat`, `isText` out of `windows`.

Acceptance: the 82 files pass; no file of `built-ins/Iterator` is lost; a program without a helper object keeps its
bytes.

## Result

Measured on the IR path, standalone, 2026-12-24, together with #9039 and #8961: 78 of the 82 files pass, where none
did. Of the 312 files of `built-ins/Iterator`, 238 newly pass and none is lost.
`tests/issue-9054-iterator-zip.test.ts` compares with the proposal's steps, written in JavaScript and run in Node.

What still fails, by cause:

- `prop-desc.js` of both, as of `Iterator.from`: the test runner declares its own `Iterator` before the test
  (`scripts/test262-iterator-binding.mjs`) and copies the statics by assignment, so they are enumerable. The realm's own
  are not. The declaration can go for the Prepared path once #8961 is on main; that is a change of its own.
- `result-is-iterator.js` of both: `wellKnownIntrinsicObjects.js` calls `Function` with text known only at run time.

Left out, as on main: a program that replaces `return` of %ArrayIteratorPrototype% aborts, and `zipKeyed` of a typed array
traps.

Size: a program that calls `map` on a generator grows from 78,039 to 78,134 bytes. A program with an own method `zip`
next to a generator grows by 616 bytes. Array code keeps its bytes.

## Review

A review with fresh context ran 16 programs against the steps of the proposal. It found one wrong result: a Proxy among
the zipped values aborted, and so did one given to `Iterator.from` or answered to `flatMap`. `flattenable` now reads a
Proxy like an object. Also corrected: a close for zipped iterators that `flatMap` alone needs, branches on the static's
name, two casts, a copy of `emptyArray`'s start, and names and comments. Tests for proxies and for throwing getters are
added.
