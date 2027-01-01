---
id: 10694
title: "A variable that starts as an object literal and later holds a number, in a program whose analysis gives up"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
related: [9764, 9382, 8391, 10192]
---

# An untyped object literal is still an object

## Problem

Two tests of react-dom's `ReactUpdates-test.js` fail on the npm page (2,863 of 2,865 pass, measured 2026-12-31). React
gives a component's place in its error message with `describeNativeComponentFrame`. Its minifier uses one variable
twice: `var RunInRootFrame = { DetermineComponentFrameRoot: … }`, later `RunInRootFrame = 0`. js2 stopped there with
`assignment to "RunInRootFrame" (dynamic<tag:6>) got dynamic<tag:3>`.

`storeRetypes` finds such a variable by comparing the type of its first value with that of each store. In this program
of 21,000 lines the object flow gives up, and the checker then has no type for any value, not even for the literal.
Without a first type, `storeRetypes` answered no. The function alone, or react-dom's client alone, compiles.

## Implementation Plan

- `boxedForOtherStores` in `src/ir/from-ast.ts` already makes up for missing types: where the lowered first value is a
  number or a boolean, it asks whether a store is of another type. It now does so for an object too. What type a
  lowered value has is a question of its own, `loweredJsType` beside `irOperandFamily`.
- `tests/issue-10694-untyped-literals.test.ts` lets the analysis give up, on both backends.

A first version looked at the syntax of the first value in `storeRetypes`. The review showed that it missed
`c ? {…} : {…}`, `w = {…}` and `(0, {…})`; the lowered value covers all of them.

## Acceptance criteria

- The test passes, and react-dom's two tests no longer stop at the assignment.
- The byte comparison of 805 programs shows no change.
- Quality: no second mechanism beside `boxedForOtherStores`.

## Result

The new test has four forms on two backends; all eight fail before the change. The 805 programs keep their bytes.

react-dom's two tests no longer stop at the assignment (run of 2026-12-31 with the suite's own harness), but they still
fail, now at their only comparison. They expect `in NonTerminating (at **)`, and the test's helper writes `(at **)` only
for a stack line with a position in it. js2's errors have no such lines: `stack` is the header alone (#8686). The two
tests need stack frames with positions, which is a feature of its own.

Left open: `c ? function () {…} : function () {…}` as the first value, with a number later, still stops in a program whose
analysis gives up.
