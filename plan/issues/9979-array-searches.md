---
id: 9979
title: "Proven arrays: `concat`, `join`, `includes` and `indexOf`"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [9115, 9888, 9944]
depends_on: [9944]
---

# #9979 — Proven arrays: `concat`, `join`, `includes` and `indexOf`

The next four methods after #9944. One of them on an array still refused it and all arrays that meet it, so that they became
hash tables. `join` alone stands at the end of many programs that only build a list of numbers or texts.

## Implementation Plan

- **Which calls are answered** moves from `array-uses.ts` to its own module, `analysis/object-flow/array-calls.ts`: what each
  method asks of its arguments. `array-methods.ts` names the four.
- **`includes`, `indexOf`** look for any value, from a number on. `indexOf` passes a hole over and finds undefined, and nothing
  tells the two apart in a proven array. So it refuses an array that can lack an element, if the program can look for undefined.
- **`join`** takes only elements that are texts, numbers, Booleans, null or undefined: an object could run code of the
  program. The analysis counted the array itself as converted, by which it was no proven one; now only its elements count.
- **`concat`** gets values that are never objects, or arrays that are proven ones too. Any other object could bring
  `Symbol.isConcatSpreadable`. An ordinary array cannot take the elements, so what `concat` makes is proven, or nothing is.
- **At run time** a literal with `...` and `concat` build their array with the same class (`JoinedArray`). The two searches
  are one loop, which compares numbers without an object where both sides are numbers. The slots of the loops move to
  `classes/proven-array-slots.ts`, which `proven-array-callbacks.ts` shares.

  `array-methods/vec-search-join.ts` has loops for number vectors, texts and Booleans, without holes that one can look for,
  without mixed elements, and with a length that is a word. They stay apart.

Not here: `sort`, `shift`, `unshift`, `splice`, `reverse`; `join` of nested arrays; `concat` of an instance.

Acceptance: the programs of the test answer as in Node on both backends with exactly the named arrays proven; the calls of the
table faster than on a hash table.

## Test Results

µs per call on 100 elements, best of 15 runs of 100 calls, Node 22, one container, 2026-12-27:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `a.concat(a, 5)` and the sum | 0.54 | 9.60 | 2.27 | 7.52 | 1.89 |
| `includes` of a number | 0.10 | 2.27 | 0.50 | 2.10 | 0.49 |
| `indexOf` of a number | 0.08 | 1.53 | 0.36 | 1.33 | 0.35 |
| `indexOf` of a text | 0.31 | 1.85 | 1.01 | 1.62 | 1.13 |
| `join` of numbers | 7.98 | 9.36 | 7.82 | 8.47 | 7.04 |
| `join` of texts | 2.33 | 3.30 | 2.56 | 2.96 | 2.54 |

The 33 programs of `issue-9979-array-searches.test.ts` and 84 random programs answer as Node does. Some rows of older tests
used `join` as their example of what is refused, or gave their answer by it, and now do so in another way.

## Review

A review with fresh context compared 125 programs and 21 random ones with Node, on both backends, and found no wrong answer
that is new. Worked in:

- `includes` tested each element for NaN. It now looks once whether the value itself is NaN.
- `join` of a hole finds the element of a prototype, which the analysis did not count as converted. That was wrong before, too.
- The rule for what an ordinary array cannot take says so again.

- `concat` stored each hole of an array whose length goes beyond the vector, 2^23: 24 million holes took 35 s, where a hash
  table took 4 s. Copies now leave the holes out. A check of that program, with Node, the claims and both backends, takes
  16 s in all. `[0, ...a]` and `slice` gain the same.
