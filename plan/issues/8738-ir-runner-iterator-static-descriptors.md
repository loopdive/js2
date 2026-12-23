---
id: 8738
title: "On the IR path the test262 runner's Iterator binding copies the statics with their descriptors"
status: in-progress
assignee: ttraenkler/session-k
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: testing
goal: ir-full-coverage
sprint: current
depends_on: [8361]
related: [5254, 6492, 8397]
---

# #8738 — The runner's Iterator binding and property descriptors

## Problem

A test that names `Iterator` gets a declaration of the runner in front of it (`scripts/test262-iterator-binding.mjs`): a
`function Iterator() {}` with %IteratorPrototype% as its `prototype` and the statics of %Iterator%. It copies the statics
by assignment, which makes them enumerable. In the realm (#8361) they are not. So
`built-ins/Iterator/{concat,from}/prop-desc.js` fail on the runner's object, not on ours.

**Without the declaration nothing works yet.** 18 small programs that use the real `Iterator`, Prepared path, standalone,
`b42ebaad8e`, 2026-12-23: 14 are refused (`identifier "Iterator" is not in scope`), 4 trap (`Iterator()`, `new Iterator()`,
`globalThis.Iterator` and the global object's own property).

## Implementation Plan

1. `scripts/test262-iterator-binding.mjs`: one template with the line that copies a static as its parameter.
   `ITERATOR_BINDING_PREAMBLE` stays, byte for byte. `iteratorBindingPreamble(compilerPath)` answers it, or on the IR path the
   text that copies the descriptor.
2. The three assemblers (`test262-original-harness.ts`, twice, `test262-runner.ts`, `test262-fyi-reader.mjs`) ask that
   function instead of reading the constant. None tests the compiler path itself.

**Acceptance.** Correctness: no loss in the 781 files whose code names `Iterator`, on the IR path; the other lanes' text is
unchanged. Quality: one template, one place for the condition.

## State (2026-12-23)

Paused: the project lead decided to land the open pull requests first. Done: the implementation and its test
(`tests/issue-8738-iterator-binding-descriptors.test.ts`, 3 pass). **Not done:** the comparison of the 781 files, base
`b42ebaad8e` against this branch. No pull request before it shows no loss.

## Follow-up

Drop the declaration on the IR path. It needs two things in the compiler first:

- %Iterator% as an abstract constructor (#8397, PR 8440), which conflicts with #8361 in 14 source files;
- the global name `Iterator` in the Prepared realm, which no PR has.
