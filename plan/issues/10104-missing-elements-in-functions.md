---
id: 10104
title: "IR: compare, keep and answer an element that may be missing, passed to a function"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8968, 8993, 9107, 9121, 10052]
assignee: "ttraenkler/faster-equivalents"
origin: "Project lead, 2026-12-27: transform code into something that does the same more efficiently"
---

# #10104 — Missing elements in functions

## Problem

`less(heap[i], heap[j])` passes elements of a typed array that may be missing. The parameter is a number if no use of it
tells `undefined` from NaN (#8968). Three common uses counted as telling: `a !== b` between two such parameters,
`let v = 0; if (…) v = a;`, and `return a`. The parameter then is a dynamic value and each call boxes its arguments.

Of the 198 larger programs, three do this. Rewriting the uses by hand made the two slow ones 3.5 and 6 times faster
(2026-12-27, main `ef1956a9b`), so the cause was proven before the change.

## Implementation Plan

- **Structure.** `functions/missing-element-uses.ts` stays the one place that lists the uses of a parameter. It follows a
  value into a local and out of the function, as `number-consumers.ts` does on the typed program (#8993, #9121).
- **The rule for `===`** exists in `number-consumers.ts`: two missing elements are equal, two NaN are not, so the numbers
  can be compared if at most one side may be missing, or if neither is NaN for another reason. It becomes `areComparable`
  of `missing-numbers.ts`, and both callers ask it. Before the types are known, the same module answers from the names
  alone: it reads three questions about declarations off the oracle, which `number-parameters.ts` can answer.
  `functions/untyped-missing-numbers.ts` is that second caller.
- Where both sides may be missing, the other side has to be held as a number as well: an element read, or a number by its
  own proof. A variable of the module keeps `undefined`, which differs from the NaN in the parameter.
- `isUpdate` moves to `analysis/operand-admissibility.ts`, below the four modules that ask it.
- `mayBeMissing` learns about parameters, so that `equatesMissing` lowers the comparison to one that finds two NaN equal.
- `v === v` compares a missing element with itself, so it leaves the list of telling uses in the test of issue 8968.
- **Acceptance.** Programs that read in front of the arrays and behind them answer as Node does, for each use and for
  each way in which NaN can mix in; random programs too; no program of the 198 gets slower. No second list of uses and no
  second rule for `===`.

## Result

2026-12-27, 198 larger programs built with main `ef1956a9b` and with the change, both backends, after `wasm-opt -O3`.
Three programs change, the others keep their bytes.

| program | backend | before | after | module before | after |
| --- | --- | --- | --- | --- | --- |
| minimax-marker-watershed | WasmGC | 246 ms | 35 ms | 78 KB | 4 KB |
| | linear memory | 171 ms | 27 ms | 110 KB | 6 KB |
| image-row-predictor | WasmGC | 22.8 ms | 11.2 ms | 85 KB | 27 KB |
| | linear memory | 22.7 ms | 11.2 ms | 87 KB | 3 KB |
| shunting-yard-expr | WasmGC | 0.36 ms | 0.34 ms | 9.6 KB | 5.1 KB |
| | linear memory | 0.36 ms | 0.33 ms | 13.2 KB | 5.2 KB |

Random programs that pass elements through functions, on both backends, against Node: 0 of 601 answer differently
(parameters that are written, variables of the module, `||`, stores under a missing key, comparisons with an element).
The same generator finds a wrong answer in 12 of 97 programs with the first version of this change. 1,994 simpler
runs agree as well, 36 stop with a trap that main has too.

## Left out

- `c ? a : b` that chooses between two parameters, and a variable of the module that takes one.
- `const b = B[j]; a === b`, with a parameter `a`: whether `b` becomes a number is known only with the types.
- A function whose result is an element itself (`return label[x]`) stays with #9121.
- A store of an element that may be missing into a parameter: the parameter stays dynamic.
