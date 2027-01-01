---
id: 10874
title: "Two number boxes are compared by the numbers in them"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: performance
sprint: current
related: [9569, 8941, 9106]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 13
  reason: "2027-01-01: two comparisons join the conversions that this pass answers from the number in a box. They share its table of boxes and its list of replacements."
---

# Two number boxes are compared by the numbers in them

## Problem

A version of a function for guessed kinds (#9569) gets its numbers as `f64` and boxes them for the body that was legalized for any kind.
Tests of the kind are folded and conversions give the number back, but `a === b` still called `__js_strict_eq` with two boxes, and
`a < b` still asked for the difference of two small integers first. In tsc 5.9.3 `compareComparableValues` is such a function: it
took 6 % of the time of a project with very large types, and `__js_strict_eq` another 3 % (sampled 2027-01-01).

## Implementation Plan

- `forwardBoxedNumbers` knows the number in each box. Where both operands of `js.value.strict_eq` are number boxes, it becomes `f64.eq`;
  the difference of two such boxes becomes the constant for a miss, so that the comparison of the numbers behind it is left.
- The boolean conversions that the pass replaces and these comparisons share one list of replacements. The constant for a miss comes from
  `missedShortcut`, which `split-numbers.ts` uses as well.
- Acceptance: the version for numbers of such a function has no call, and the answers are those of node for -0, NaN, and the limits of
  small integers.

## Result

Linear backend, `clang -O3` without training (2027-01-01, main 1f04a92fd0): a comparison of an object's number with another one in a
loop takes 4.0 ns instead of 11.3 ns. Node 25.9 takes 1.3 ns.
