---
id: 9110
title: "A search for the place of a key compares one element at a time on linear memory"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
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
- The pass runs behind `widenIntegers`, which gives an index its type, and before `branchOnOperands`, behind which a loop has no
  condition any more.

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

## Result (2026-12-24)

RESULT9110

## Tests

`tests/issue-9110-search-loops.test.ts`: 25 loops that compare 16 elements at once and 16 that do not, each against the JS engine
on both backends, from many places with failing elements at many others.
