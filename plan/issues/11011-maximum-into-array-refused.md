---
id: 11011
title: "A program that keeps a maximum of elements and stores it into an array is refused"
status: ready
created: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: arrays
goal: correctness
related: [8394, 9511]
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

The case "a maximum" of tests/issue-8394-unroll-and-jam.test.ts has failed for this. It tests how loops are grouped, so it
converts the element with `+` now.

## Implementation Plan

Ask the same question in both places: an array into which a value with a dynamic home is stored holds dynamic values. The
variables are decided in `src/ir/dynamic/source-dynamic-locals.ts`. Acceptance: the program above and the one of #8394
without the `+` answer what Node does on both backends, and arrays of proven numbers stay vectors of f64.
