---
id: 8790
title: "Read the parts of a split as strings, with one check of the array in place of one per element"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: strings
goal: performance
related: [8500]
# Not on main yet, so not in `related`: 8369 (number vectors), 8624 (string methods called directly).
---

# #8790 — reading the parts back costs more than `split`

## Problem

Measured 2026-12-23 on the branch of #8624 (string methods called directly, b7ec291c57) with a text of about 1,000 characters made
at run time, microseconds of thread CPU time per text:

| Parts × characters | Step | V8 | WasmGC | linear |
| --- | --- | ---: | ---: | ---: |
| 100 × 9 | `split` | 2.23 | 1.54 | 2.17 |
| | `split`, then `parts[k].length` of each | 2.29 | 3.59 | 4.93 |
| 500 × 1 | `split` | 6.40 | 3.86 | 5.80 |
| | `split`, then `parts[k].length` of each | 6.43 | 13.84 | 18.17 |

`split` itself is faster than V8's. Reading one part back costs about 20 ns on WasmGC and 25 on linear, V8 less than 1. For every
element the loop asks whether the array is still dense, whether the index is inside, and which type the value has.

`string/split` and `mixed/csv-parse` split literals, and V8 keeps the parts of a literal's split (28 ns against 229 ns per
split of eight parts). That part of the distance is not reachable by a faster `split`.

## Implementation Plan

Draft, to be completed after #8624 has landed.

- `split` answers an array of strings only. While that array does not leave its function and nothing writes into it, an element
  inside its length is a string. #8369 has this proof for numbers (`source-number-vectors`); extend it by the source of the
  elements, not a second one beside it.
- The array of such a `split` is a vector of string references: no realm array, no check for density, the index test only.
- `parts[k].length`, `parts[k] === "x"`, `Number(parts[k])` and `parts.length` then work on the string itself.
- Everything the proof does not cover (the array leaves the function, a changed `Array.prototype`, `split` with a `limit` that is
  no number) keeps today's way. The number vectors have the list.

### Acceptance

- `string/split` and `mixed/csv-parse` on both backends, before and after in turns; target: reading a part costs at most what the
  same loop costs over an array of numbers.
- No other benchmark is slower or larger. Memory is reported with the time.
- Random programs against JavaScript without a difference, on both backends, with holes, out of range reads and writes.
- Quality: one proof for vectors of numbers and of strings.
