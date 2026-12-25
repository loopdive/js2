---
id: 9602
title: "Arrays with gaps stay fast, and whole numbers are not turned into decimals to be compared"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-25
assignee: ttraenkler/typescript-compile
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: arrays, strings
goal: performance
related: [8946, 8536, 9133, 9313, 9360]
---

# #9602 — Arrays with gaps, and whole numbers

## Problem

Found in profiles of the compiled TypeScript 5.9.3 compiler (`scripts/typescript-compiler/run.mts checker`), 2026-12-25.

1. `nodeLinks[getNodeId(node)] ??= new NodeLinks()`: the ids grow and only some of them get an entry. An array with an
   index beyond 127 and a gap moved into the hash table for good (#8946 filled only short arrays). `getNodeLinks` and
   `getSymbolLinks` took 126 ms of a round of 2,300 ms.
2. In the scanner's hottest closures nearly every hot machine instruction converted a whole number to a decimal and
   back: `i32.trunc_sat_f64_s(f64.convert_i32_s(length))`, or `f64.eq(f64.convert_i32_s(unit), 10)`. The bodies of the
   operations write them, behind the passes of the IR that remove the others.
3. `codePointAt` read two code units for each character, although only a leading surrogate needs the second.

## Implementation Plan

| Module | Change |
|---|---|
| `runtime/wasmgc/values/filling-array-bodies.ts` | `filling` is a window: it begins at the index `first`, holds `count` elements, and grows at least twofold in either direction. An array is filled while its span is at most 1,024 places and 8 more for each element; a place takes 4 bytes, an entry of the table about 60 |
| `dense-array-bodies.ts` | `first` and `count` instead of `holes`; `requireFillingElement` moves the index into the window, once for all readers |
| `index-operation-bodies.ts` | a hole answers `undefined` at once while no prototype holds an index; `in` asks a filling array too |
| `backend/wasmgc/program/word-operations.ts` (new) | the last pass over the code: a comparison or conversion of numbers that were i32 just before uses the i32. It asks `call-operands.ts` for the operands |
| `wasm/model/branch-targets.ts` | which labels an instruction names is written once, for `oneBlockDeeper` and the new `branchesTo` |
| `ir/program/string-operands.ts` | the second code unit is read in the arm of a leading surrogate |

Acceptance: the same answers as Node (tests below, #8946 and #8536 unchanged), both small programs faster, TypeScript no
slower.

## Result

Paused 2026-12-25 23:10Z, because no new pull request is to be opened. The branch `claude/lists-with-gaps` has everything.

- A table by growing ids: 1,099 ms before, 141 ms after, Node 214 ms. A scan by `codePointAt` on Node 26: 29.4 and 25.1 ms
  (single runs on a busy machine).
- The compiled TypeScript compiler with arrays with gaps and remembered property places together: 1.78 s a round before,
  1.58 s after, on Node 26. The removal of the number conversions showed no gain there: 1.67 to 1.69 s against 1.59 to
  1.68 s in alternating runs.
- `tests/issue-8536-dense-arrays.test.ts` was not run on this branch, only on the tree it comes from.

### Open findings of the review (fresh agent, no wrong answer found)

1. **Must be fixed before a pull request:** `requireNoNull` in `filling-array-bodies.ts` looks at every element each time a
   dense array begins to fill. `for (let i = 0; i < n; i += 2) { a[i + 1] = i; a[i] = i; }` is quadratic: 6,410 ms for
   n = 200,000, 202 ms before. Remember that the elements hold no null, or bound the search; add the program to the tests.
2. `operandPlace` in `call-operands.ts` knows neither `sequence.length` nor `sequence.get_unsigned`, so some comparisons stay.
3. `buildFillArray` asks `indexFreeChain` twice when it begins to fill, and before the cheap test of `elements`.
4. Texts: the header of `index-operation-bodies.ts` (line 6), the name `isElement` there, the limit of `FREE_PLACES`
   (`widen` can allocate twice the window), and `word-operations.ts` cites #9360 instead of #9602.
5. `undefinedValue` is built for all index operations, and only `get` uses it.

Tests: `tests/issue-9602-arrays-with-gaps.test.ts`, `tests/issue-9602-whole-numbers.test.ts`.
