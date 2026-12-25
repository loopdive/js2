---
id: 9228
title: "Prepared path: test262 runs against the realm's own Iterator, and Iterator.from reads proxies"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2025
goal: ir-full-coverage
sprint: current
related: [5254, 8358, 8371, 8687, 8961, 8982]
---

# #9228 — The realm's Iterator in the test262 assembly

## Problem

The test262 assembly puts a stand-in `function Iterator() {}` in front of every file that names `Iterator`, for the
ordinary pipeline, which has no such global. The Prepared path has it (#8961) and was measured against the stand-in, so
three files failed for a fault that is not the compiler's: `Iterator()` answered `undefined`, and `Iterator` was not the
`constructor` of its prototype. Two more files failed because Iterator.from ended at the run-time abort over a proxy.

## Implementation Plan

- `tests/test262-original-harness.ts`: `assembleOriginalHarness` takes what the compiler under test brings
  (`HarnessRealm`). `tests/test262-shared.ts` and the census pass it for the Prepared path; the ordinary pipeline's
  assembly does not change.
- `src/ir/program/dynamic-iterator-from.ts` (GetIteratorFlattenable, Iterator.from) and `dynamic-iterator-concat.ts`
  dispatch with the chains that answer a proxy, and the test of an %Iterator% asks `inheritsFrom`, which walks a proxy's
  chain by its [[GetPrototypeOf]].
- `isIterable` told every object but a proxy. With the proxy it is `IS_OBJECT`, so it goes.

Acceptance criteria: the five files pass and no file that names `Iterator` is lost.

## Result

The five files pass. Open: `Iterator/prototype/{constructor,Symbol.toStringTag}/weird-setter.js` call the setters of
the two accessors, which have no algorithm yet; it needs the program-side accessors of PR 9058.

Tests: `tests/issue-9228-iterator-from-proxies.test.ts`.
