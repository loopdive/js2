---
id: 10940
title: '`"a" === x` is as fast as `x === "a"`'
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
goal: performance
related: [10771, 10808]
---

# #10940 — A string literal on the left of a strict equality

## Problem

On both backends the strict equality of a value of any kind with a text of one character tests its one unit, and with a
longer text its length first (#10168, `src/backend/wasmgc/program/literal-string-equality.ts`). That step looks for the
literal on the right. With `"a" === x` it finds none, and the program calls the general comparison of two values. Minifiers and
some authors put the literal first: the json program of "Are We Fast Yet" does so for every character
(`while (" " === this.current || "\t" === this.current …)`).

## Implementation Plan

- `tryLowerDynamicEq` (`src/ir/from-ast.ts`) makes the equality of two carriers for every equality operator of the source. It
  gives them in turned order where the left one is a string literal. Both operands have been computed by then, a literal
  converts nothing, and equality is symmetric, so nothing that the program can see changes order.
- No new module, no new arm: the two backends stay as they are. The function loses a parameter that
  repeated the operator of its expression.
- Not included: `switch ("a") { case x: … }`, which makes its comparisons itself and which nobody writes; numbers, where the two
  spellings also compile to different code, but the one with the literal on the left is the shorter one.
- Done when both spellings compile to the same number of instructions for `===` and `!==`, and answer as in the JS engine for
  values of every kind. `==` and `!=` have no short form on either side.

## Result

`tests/issue-10940-literals-on-the-left.test.ts` (8 rows). The two rows that compare the size fail without the change.

json of "Are We Fast Yet" in Node 25, second of two runs, 2027-01-01, best of three:

| program | before | after | V8 |
| --- | --- | --- | --- |
| classes written as plain declarations, on main 7455e17370 | 559 ms | 514 ms | |
| as bundled, on #10771, #10808 and #10941 | 150 ms | 102 ms | 64 ms |

## Review

A reviewer without the author's context compared 41 values in 29 comparisons and both orders, conversions, exceptions and
`switch` with Node on both backends and found no difference. Its findings on quality are in: the title and the tests no longer
claim more than string literals in strict comparisons, and the function keeps its early returns.
