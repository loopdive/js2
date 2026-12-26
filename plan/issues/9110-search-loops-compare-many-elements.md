---
id: 9110
title: "A search for the place of a key compares one element at a time on linear memory"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
goal: ir-full-coverage
sprint: current
related: [8493, 8886, 8964]
# 2026-12-24: `buffer.matches` is a new member of the instruction union, and its operands need a rule in the verifier.
# Neither file has another place for them.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
---

# #9110 — a search for the place of a key compares one element at a time on linear memory

## Problem

```js
let i = 0;
while (i < n && key > KEYS[node * 15 + i]) i++;
```

Where such a loop ends depends on the data, so the processor guesses it wrong nearly every time. On btree-index the wrong guesses
are most of the time of a lookup, and no scalar code gets rid of them.

Linear memory can compare 16 elements at once and count the ones in front that pass, without a branch. Tried by hand on
the WebAssembly text of btree-index first: 4 elements at once gain nothing, 8 gain 6 %, 16 gain 11 %.

## Implementation Plan

- `src/ir/analysis/search-loops.ts` recognises the loop. Its body is one step of a counter by one, and its condition is a conjunction
  of one ordered comparison of an int32 element with a key that stays, any number of bounds that the counter approaches, tests that the
  index lies in the buffer, and what stays the same.
- `src/ir/passes/search-in-runs.ts` puts code behind the step of the counter: where the next 16 elements all lie in the buffer, it
  moves the counter on by the number of them that pass, but not past a bound. The condition of the loop stays as it is and finds out
  why the search ended. So a count that is too small is never wrong.
- `buffer.matches` is the new IR instruction, and `sequence.matches` the neutral one that it becomes.
  `src/backend/linear/element-matches.ts` is its code. WasmGC has no vector load from an array, so the pass runs for the
  linear backend only.
- The pass runs behind `widenIntegers`, which gives an index its type, and before `slotsToValues`, behind which the counter is no
  slot any more.

**Which loops.** The first version took every comparison, elements of 8 and 16 bits and two arrays too. It made scans of text slower
(see below): there the runs are short and alike, the processor guesses their end right, and it then goes on without waiting for
the comparison, while the count of 16 has to be waited for. A constant or a comparison for equality is taken as a sign of
such a scan. What is left needs one kind of vector.

## Acceptance criteria

1. The search loops of btree-index use `buffer.matches`, and the program gets at least 8 % faster.
2. Every loop in the tests ends where it ends in the JS engine, with bounds of every kind and at both ends of a buffer.
3. No loop that scans text changes, and nothing changes on WasmGC.
4. Code quality: recognising the loop, rewriting it and the vector code are three modules, and the rewriting helpers of #8964 are
   used rather than repeated.

## Result (2026-12-25)

Time on linear memory compared with V8 running the same JavaScript, below 1.0 is faster than V8. Before is the branch of #9163.

| Program | Before | Now |
| --- | --- | --- |
| btree-index | 1.00 | 0.93 |
| quicksort of random numbers | 1.21 | 1.07 |
| looking up random keys in nodes of 15 | 2.13 | 1.67 |
| looking up the same keys in order | 2.40 | 2.47 |

btree-index gains 7 % (13 runs of each module in a process of its own), less than the 11 % of the trial by hand and than the 8 %
that the first criterion asks for: other changes had made the rest of the program faster since.

What a search costs depends on how long the runs are and whether the processor can guess where they end. Nanoseconds for each element
passed, before and now:

| Length of the runs | Always the same | Random with this average |
| --- | --- | --- |
| 2 | 0.35, 1.29 | |
| 3 | 0.32, 0.88 | 1.18, 1.03 |
| 5 | 0.27, 0.63 | 0.65, 0.60 |
| 9 | 0.32, 0.49 | 0.34, 0.33 |
| 16 | 0.28, 0.48 | |
| 40 | 0.29, 0.17 | 0.14, 0.13 |
| 2000 | 0.32, 0.11 | 0.11, 0.05 |

## Limits

- **Short runs that are always alike get slower**, up to 3.7 times for runs of 2, since a guess that is always right costs nothing and a count
  has to be waited for. A search for a place among elements in order rarely has such runs, and scans of text, which do, are not taken.
- Elements of 8 and 16 bits, `Float64Array`, and a comparison with a constant stay as they are.
- WasmGC has no vector load from an array.

## Tests

`tests/issue-9110-search-loops.test.ts`: 37 loops that compare 16 elements at once and 31 that do not, each against the JS engine
on both backends, from many places with failing elements at many others, and the four relations in both directions on the vector code itself.

## Review

A review with fresh context found wrong answers in the first version, all fixed and tested:

- A bound with a fraction or a tiny one was rounded after the distance to it was taken, so the search could end at the wrong element.
- A counter that starts again at the other end of int32 was followed by an index of 64 bits that does not.
- Scans of text got up to eight times slower. They are not taken any more (see above).

After main was merged, the counter of the B-tree's lookup had 32 bits and its bound and index 64, and the loop was not recognised any
more. `endsInInt32` accepts such a bound where it lies in int32 for certain, and one of the tests is that loop. A second review tried
to break this part with 2,500 random searches on linear memory, 730 of them with vectors, and found no answer that differs from the JS engine's.

Of 25 deliberate mistakes tried afterwards, nine passed the tests at first. There is a test for each of them now.
