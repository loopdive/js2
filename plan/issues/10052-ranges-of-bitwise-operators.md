---
id: 10052
title: "IR: an index out of a bitwise operator surely finds an element"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [3760, 8886, 9076, 9091, 9472, 9562, 10016]
assignee: "ttraenkler/faster-equivalents"
origin: "Project lead, 2026-12-27: transform code into something that does the same more efficiently"
---

# #10052 — The range of a bitwise operator

## Problem

A pass of a radix sort, with the arrays `source` and `to` as parameters:

```js
const bucket = (key >>> bits) & 7;
const place = counts[bucket];
to[place] = key;
```

`counts` has 8 elements, so `counts[bucket]` is one of them. The proof of integer ranges (`staticIntegerRange`) knew
`+ - * << %` and no other operator, so the element counted as one that may be missing. A store under a key that may be
missing creates the property `"undefined"`, which an array that is passed on does not have, and the whole program fell
back to arrays of the realm.

## Implementation Plan

Measured on main `f723a4f38` (2026-12-27): of 198 larger programs, `radix-sort-histogram` takes 1.9 ms on WasmGC and
2.2 ms on linear memory, V8 0.07 ms. With `| 0` behind the read by hand, 0.07 and 0.06 ms.

Four places knew ranges of bitwise operators: `operator-ranges.ts` all of them, for instructions of the IR; and on the
source `index-bounds/values.ts` (a literal on the right), `loop-counter.ts` (a literal shift, no mask) and
`static-numeric-range.ts` (`<<` alone).

- **Structure.** The rules for the IR serve the source too, as `bitwiseRange` of `operator-ranges.ts`: it gets the ranges
  of the operands that are known. `provenIntegerRange` asks it, the copies in `loop-counter.ts` and `integer-range.ts`
  (`shiftRangesLeft`) go, and the one in `index-bounds/values.ts` only makes ranges of its literals. The table from an
  operator's token to its instruction moves from `i32-slots.ts` to `operand-admissibility.ts`, where `isBitwiseOperator`
  is the same question; the other place would have closed a cycle of imports.
- **A length that is no longer pure.** `f() & 0` has a range of one value now, and still calls `f`. Who takes a range of
  one value for a constant and does not evaluate the expression asks `staticIntegerConstant`, which wants every operand
  known, down to the names and literals. It replaces `constantInteger` and the same test in `allocatedFill`.
- **BigInt.** `a & b` of two BigInts is a BigInt, so one operand must be a known Number. With one of each the operator
  throws.
- **Acceptance.** The radix sort is as fast as with `| 0`; every answer of the operators lies in the range for all pairs
  of ranges over the edges of int32, uint32 and the safe integers, fractions included; no build of the 198 programs
  changes for the worse; no second copy of the rules.

## Result

2026-12-27, both backends, 198 programs built with main `c81924d3a` and with the change, after `wasm-opt -O3`: only
`radix-sort-histogram` changes.

| | before | after | V8 | module before | module after |
| --- | --- | --- | --- | --- | --- |
| WasmGC | 1.66 ms | 0.07 ms | 0.07 ms | 84 KB | 51 KB |
| linear memory | 1.91 ms | 0.06 ms | 0.07 ms | 120 KB | 37 KB |

The direct compiler computed `(k * 3) % 7` in i32 where the product could wrap. A masked `k` would have reached that more
often, so the dividend must fit int32 there now.

`issue-3760` (20 tests) and `issue-4150` (1 test) fail on main with the same tests.
