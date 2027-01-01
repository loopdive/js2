---
id: 11011
title: "A program that keeps a maximum of elements and stores it into an array is refused"
status: done
created: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: arrays
goal: correctness
related: [8394, 9511]
layer-budget-allow-middle:
  count: 8
  reason: "2027-01-01: two analyses that disagreed about a local now ask the same proof; there was no second rule to remove"
---
# #11011 — A maximum stored into an array

    export function run() {
      const a = [1, 5, 3], c = [0, 0];
      let s = 0;
      for (let k = 0; k < 9; k++) { const v = a[k % 3]; if (v > s) s = v; }
      c[1] = s;
      return c[1];
    }

On main 3e17a42385 (2027-01-01), standalone: `element-store value dynamic into f64 vec not in IR scope`
(`lowerElementStore`, src/ir/from-ast.ts). `s` may be undefined, as an element behind the end is, so it has a dynamic home.
The array `c` is still a vector of f64, because its declared type says number. The two sides disagree.

The case "a maximum" of tests/issue-8394-unroll-and-jam.test.ts has failed for this.

## Cause

Two proofs disagree about a local like `s`. `source-number-vectors.ts` proves `a` and `c` number vectors: `s` is only used
as a number, so NaN can stand for a missing element in it. The object flow sees that `s` may be undefined: `changesType`
gave it a dynamic home, and `localStorage` a slot for "a number or undefined". A read of either is a dynamic value, which
a number vector does not take.

## Implementation Plan

`sealedSites` (`src/ir/classes/sealed-instances.ts`) asks the proof of the number vectors in both answers: a local that
`onlyHoldsNumbers` gets neither home. No new analysis.

Acceptance: the program above and "a maximum" of #8394 answer what Node does on both backends, and a local whose missing
element shows (`=== undefined`, `typeof`, text) still does.

## Result

As planned. `tests/issue-11011-maximum-into-array.test.ts` has 14 programs; "a maximum" of #8394 stores its value again
without a `+`.
