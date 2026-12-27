---
id: 10084
title: "A loop over `[x]`, or over `c ? xs : [x]`, makes an array for one value"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: for-of, array patterns
goal: performance
depends_on: [10062]
related: [9598, 9968]
---

# #10084 — An iteration over one value

## Problem

`for (const child of Array.isArray(value) ? value : [value])` makes an array for each value that is no list. An array is
four objects of about 175 bytes. A round that parses Acorn's own source and walks the tree allocates 64 MB; 29 MB of
them are these arrays (counted on 2026-12-27 on top of issue 10062, with a counter at each allocation of the
program).

## Implementation Plan

- `src/ir/passes/single-value-iterations.ts` (new): a rewrite of a function in front of the legalization, called next to
  `copyInBlocks` and `guardNumberLoops`. An open of an iteration whose iterable is an array literal of one element, or a
  conditional with one as an arm, and where nothing else uses the array, becomes `IR_DYN_ITERATOR_OPEN_SINGLE(value,
  single)`. `yield*` is left out, because it passes the iterator's result objects on.
- `dynamic-iterator-record.ts`: the open and a family `single`. Its step yields the value once. Only steps and closes of such an open ask
  for it. When arrays are walked at once is one predicate, `walksArraysAtOnce`, for issue 10062's test and this one.
- `js.object.keeps-array-iterator`: the part of issue 10062's test that looks at the realm's two methods, without an
  array. Where it says no, the open makes the array and goes the general way.
- Reused: `rewriteBlocks`, `arrayOfValues`, `openRecord`. Folded: the tests for a call of a front-end helper
  (`isRuntimeCall`), what both rows of the realm look at (`watched`), and the test program of issue 10062
  (`tests/helpers/text-programs.ts`).

Acceptance: answers as Node on both backends, also where the program changes the iterator, its `next` or deletes it;
Acorn's walk allocates no array for single values; loops over lists are not slower; no second way to read a literal's
arguments or to open a record.

## Result

Node 25.9, builds in alternating processes, on top of issue 10062:

| | before | after |
| --- | --- | --- |
| Acorn, walk of its own tree, ms | 24 | 17 |
| Acorn, parse, ms | 27 | 27 |
| Memory allocated per round, MB | 64 | 31 |
| 1,000,000 loops over one value, ms | 56 | 36 |
| 500,000 loops over a list of 3, ms | 28 | 25 |
| 30,000 loops over a list of 100, ms | 20 | 18 |

A program's binary grows by about 0.3 KB, Acorn's by 0.2 KB.

Not covered: a program whose loops do not run by the protocol (`iteratesByProtocol`), literals of more elements, spreads.

## Review

An agent with fresh context compared about 75 programs with Node on both backends. It found one fault: the test looked at the
realm before it was initialized where such a loop is the first thing in a program that needs it. The test initializes it
now, and two programs of the test file start that way. Its remarks on the structure are done: the open stands called next to
the others, arms are changed by `withArmValues`, and the arms that hold a literal are decided once.

Tests on 2026-12-27: this issue's 44, and 5,355 more around iteration, the realm and its frozen form. One of them fails here
and before the change: `issue-3518-runtime-producers-import-boundaries`, "loads the physical type …".
