---
id: 10794
title: "The arrays of a program without a constructor are proven ones too"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [9115, 10098, 10764, 10780, 10790]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 6
  reason: "2026-12-31: the question whether a node makes an array, for the gate of the whole-program analysis"
---

# The arrays of a program without a constructor are proven ones too

## Problem

The whole-program analysis, which proves what arrays hold (#9115), runs only for a program where it can pay: one with a constructor, a typed
array (#10098), or an object literal in code that can run again. A script of functions and arrays has none of these. Its arrays stay ordinary
ones with boxed numbers, and writing 100 of them takes 1,076 ns instead of 134.

## Implementation Plan

- `mayHaveLayouts` in `analysis/object-flow/whole-program.ts` also asks `mayMakeArray` (`array-makers.ts`, beside `isArrayMaker`): an array
  literal, `Array(…)`, `new Array(…)` or `Array.from({ length })`. A quick build still looks for constructors alone.
- `compiler/ir-program-presentation.ts`: a program of numbers alone never had a reference in its locals. Now it can hold an array of its own,
  so it asks for the finalization that widens the types, as every other program does, instead of being refused.
- `arrayToFill` in `classes/proven-array-making.ts`: an ordinary copy of a proven array creates its elements (`ARRAY_APPEND_HELPER`, as an array
  literal with a spread does) instead of storing them by a general key. `slice` creates them in the specification too: no setter runs.

Code quality: the gate stays one question of two parts, no new mechanism.

Acceptance: no case below slower than before, but where noted; answers those of the JS engine on both backends; the compile time and the size of
npm files without constructors unchanged.

## Result

ns per 100 numbers, WasmGC, a program without a constructor, best of several runs on 2026-12-31, main 5dd054dc51 against this branch, which
contains #10780 and #10790:

| case | before | after | V8 |
| --- | --- | --- | --- |
| read and sum | 100 | 70 | 51 |
| sum of fractions | 121 | 62 | 33 |
| swap (reverse by hand) | 494 | 63 | 25 |
| `push` into a new array | 896 | 392 | 241 |
| `a[k] = v + k` | 1,076 | 134 | 43 |
| function passed to an own function | 817 | 95 | 101 |
| `forEach` | 557 | 60 | 170 |
| `map` | 1,469 | 273 | 164 |
| `filter` | 712 | 437 | 257 |
| `reduce` | 555 | 60 | 43 |
| `some` | 543 | 82 | 41 |
| `indexOf` | 293 | 46 | 52 |
| `includes` | 270 | 44 | 57 |
| `slice` | 179 | 91 | 88 |
| `concat` | 521 | 277 | 327 |
| `join` | 2,913 | 2,492 | 997 |
| `reverse` | 560 | 58 | 65 |
| `slice().reverse()` | 617 | 102 | 152 |
| `fill` | 296 | 56 | 65 |
| `slice().sort(f)` | 8,597 | 3,194 | 4,978 |

The last five rows are from 2027-01-01, main ff657ff22f against this branch with #10807 and #10831. Without those two, `sort` and `reverse` of a
copy would have got slower here, as the copy put the numbers into boxes again. So this one lands after both.

`realmNeeds.neverRuns` took a statement for a function that nothing runs. So where the whole-program analysis ran, a script `var` of a global that the
program reads before (`typeof parseInt; var parseInt = 7`) silently read undefined, in programs with a class already on main. Now it is refused by name everywhere.

Five npm files of 15 to 100 KB without constructors compile in the same time to modules of the same size: their literals in functions opened the
gate before. The small programs above grow by 0 to 15 KB.

Tests: `tests/issue-10794-arrays-without-constructors.test.ts`; `tests/equivalence/math-pow-coercion.test.ts` covers the program of numbers.
