---
id: 9833
title: "IR: elements that functions answer are numbers again, and a derived constructor without `super` throws"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: classes, typed-arrays
es_edition: multi
goal: ir-full-coverage
related: [8731, 8920, 8948, 9091, 9121, 9150, 9554, 9765, 9796, 9798, 9799]
assignee: "ttraenkler/number-loops"
origin: "The tests of 9091 and 8731 that are still red on main after #9765, #9798 and #9799."
---

# #9833 — the last red tests of number programs and tail calls

## Problem

Four tests stay red on main. None of them ran in a check of the merge queue.

1. #9091 "the least element", on both backends: a function returns a variable that it filled from an array. `return m` may
   give the undefined of a missing element. TypeScript's inference called that a number, and who uses the value asks
   whether the element is there. js2's own flow (#9554) says so for variables and elements, but not for what a function
   answers. That made the result dynamic, and with it the array.
2. #8731 "keeps the values of derived constructors", twice: a wrong answer. A class has a struct (#9150) although its
   constructor ends without `super(…)`, and `new` gives that struct instead of a ReferenceError:

   ```js
   class Base { constructor(n) { this.n = n; } }
   class Early extends Base { constructor() {} }
   new Early();   // ReferenceError in JavaScript
   ```

3. #8731 "keeps them for WASI, whose engines are not tested with tail calls yet": the test is out of date. WASI commands
   have gone through the same passes since #8920, tail calls among them.

## Implementation Plan

| Change | Where |
| --- | --- |
| The result of a function, and a call, are of one type where each undefined in them was read under a key. `leastFixpoint` answers it for functions that call each other, instead of a table with "not yet known" | `src/ir/functions/found-types.ts` |
| `initialValue` is shared with the module that asks for missing elements | `src/ir/dynamic/missing-numbers.ts` |
| A derived constructor takes direct calls only with a leading `super(…)` | `isClassCode` in `src/ir/classes/sealed-callables.ts` |
| Standalone and WASI share one test for deep tail calls; the comment that sent WASI another way goes | `tests/issue-8731-proper-tail-calls.test.ts`, `internal-gc-carriers.ts` |
| The queue runs the repaired files from now on (#9796) | `scripts/library-guard/root-tests.txt` |

### Acceptance criteria

- The tests of 8731, 9091 and 9121 pass.
- Programs that read missing elements through functions answer as Node does.
- Code quality: one question for "an undefined that nobody asks for", no copy of a helper.

## Result

- All tests of 8731 (24), 9091 (106), 9121 (88), 9117, 9150, 9530 and 8948 pass.
- Functions that return an element of a typed array take 600 to 700 bytes instead of 114,000 on linear memory, before
  optimization. Functions that call each other did not have this before #9554 either.
- 352 programs that read present and missing elements of eight kinds of arrays and objects through functions, methods and
  closures answer as Node does on both backends. So do 145 random class families whose constructors run `super` always,
  sometimes, twice or never.
- The 805 programs of `scripts/prepared-byte-identity.mts` and the six of wasm.fyi have the same bytes as on main.
- Wasmtime (the PyPI package of 2026-12-26) runs a WASI command with a chain of a million tail calls.

## Review

REVIEW
