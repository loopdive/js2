---
id: 10088
title: "Sums of numeric operators and comparisons with undefined compile where no type is known"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
sprint: current
related: [9353, 9045, 8896, 10024]
---

# #10088 — sums and comparisons with `undefined` where no type is known

## Problem

Two steps of the compiler can answer differently whether a value is a number, and the spot becomes "This code throws an
error when it is reached". A bundle of 1 MB has three (measured 2026-12-27, main c81924d3a6 plus #10057). In small:

- `r = 1 + (a &= 3)` and `r = 1 + (0, a & 2)`, where `a` has no type, in a method that the type analysis sees no call of:
  the provenance gives `r` a number's slot, the proof of the `+` calls the operand unprovable, and the sum is dynamic.
  (`r = r * 128 + (a & 127)`, the bundle's two, is repaired on main since #8896.)
- `function f(x) { return x === undefined }` with the only call `f(1)`, where the type analysis gives up, as it does on a
  very large program (`MOST_CALLS`): the calls give `x` a number's slot, the checker says `any`, and the comparison is
  refused.

## Implementation Plan

- `src/ir/analysis/operand-admissibility.ts`, `isToNumericBinary`: one predicate for "a numeric operator, also as an
  assignment", asked by the provenance (`source-dynamic-provenance.ts`), the `+` (`operatorAnswersNumber`) and
  `isToNumericOperation`. Before, each spelled it out, and one forgot the assignment.
- `src/ir/from-ast.ts`, `proveAdditiveOperand`: an expression that hands its operands on, chooses between them or adds
  them up (`handedOnOperands`) is a number where all of them are, as for the provenance.
- `src/ir/dynamic/undefined-operand.ts`, `mayStandForUndefined` (out of `tryLowerUndefinedCompare`): a name that was lowered to a kind
  without `undefined` never holds it. The provenance puts one that may in the carrier.

Quality: the proof asks the predicates that the provenance asks; `tryLowerUndefinedCompare` gets shorter.

Acceptance criteria: `tests/issue-10088-numbers-without-types.test.ts` passes; same bytes
for the 805 programs and Acorn; the bundle compiles without a spot that throws.

## Result

Measured 2026-12-27 on main ef1956a9bf, Node 24:

- 42 small programs with such comparisons and sums compile without a spot that throws, with the type analysis and with one
  that gives up at once; five of them had one before. Programs with values that may be `undefined` answer as in Node.
- The 805 programs and Acorn (1,160,827 bytes): same bytes as main.
- With an analysis that gives up at once, 13 npm packages (Babel's parser, css-tree, lodash, postcss, yaml ...) compile
  without a further spot of this kind.
- The bundle with this change and #10057, the plain command: no spot that throws is left (three before). 551 s, 7.5 GB at the peak,
  16.7 MB.

## Limits

`r = 1 + (0, null)` and `r = 1 + (0, void a)` in a method without a call still throw when they are reached.
