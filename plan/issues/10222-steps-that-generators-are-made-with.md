---
id: 10222
title: "Classes used with generators lose their fixed layout"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: generators
goal: performance
related: [8948, 9598, 9943, 10224]
---
# #10222 — Classes used with generators lose their fixed layout

## Problem

    function* pair() { yield new P(1, 2); yield new P(5, 3); }
    for (var each of pair()) s += each.x;

Since the last part of #9598 the object flow asks whether the file gave a generator a `next` or `return` of its own
(`hasOwnStep` in `analysis/object-flow/program-flow.ts`). The flow itself stores those two on each iterator it makes, and
the question took them for the file's. So every loop over a generator counted as one that code of the file runs, what it
gives counted as used in ways not spelled out, and `P` got no fixed layout. Answers stayed right. The row "keeps instances
across a yield and an await" of `tests/issue-8948-sealed-instances.test.ts` is red on main since then: pull requests run
only the test files that they change.

## Implementation Plan

`program-flow.ts` only: compare each step that is found with the one that the iterator was made with (`madeWith`), which
the flow knows already. No new state. The two callers stay.

A step taken from another iterator is still one of the file: `a.next = later().next` with an async generator `later`
answers a promise, which has no `value` of `a`.

## Acceptance criteria

- The row above passes again, with the rows of #9943 and #9598.
- A generator with a step of another iterator answers as in Node; its row traps without the comparison.
- Code quality: one question in one place, asked by both callers.

## Result (2026-12-27)

`tests/issue-8948` 23, `tests/issue-9598` 13 and `tests/issue-9943` 205 tests pass.

A fresh review ran 94 trial programs against Node. It found that the first version, a set of all steps of all iterators,
overlooked steps taken from another iterator and kept needless state; both are gone. It also found #10224, which main has
without this change.
