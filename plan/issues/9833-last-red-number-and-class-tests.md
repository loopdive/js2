---
id: 9833
title: "IR: elements that functions answer are numbers again, and a derived constructor without `super` throws"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-27
completed: 2026-12-27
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

Five tests stay red on main. None of them ran in a check of the merge queue.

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
4. #8495 "runs any number of iterations": `for (let i = 0; i < 3; i++) c[i] = a[i] * 3` no longer runs two iterations at
   once on linear memory. The body reuses what the test of a loop computes (#9139). Since integers are chosen after that
   step (PR 9402), the test still has the number 3 then, and widening refused every body that reads something from it.

## Implementation Plan

| Change | Where |
| --- | --- |
| The result of a function, and a call, are of one type where each undefined in them was read under a key. PR 9637 brought that to main in a form of its own while this waited; here its version stays, with the tests for it | `src/ir/functions/found-types.ts` |
| A derived constructor takes direct calls only with a leading `super(…)` | `isClassCode` in `src/ir/classes/sealed-callables.ts` |
| Standalone and WASI share one test for deep tail calls; the comment that sent WASI another way goes | `tests/issue-8731-proper-tail-calls.test.ts`, `internal-gc-carriers.ts` |
| A body may read what the test computes without the counter. The first copy takes it from the test of the group | `wideInstructions` in `src/ir/analysis/side-by-side-loop.ts`, `widen` in `src/ir/passes/widen-loops.ts` |
| The queue runs the tests of 8456, 8495, 8891 and 8963, the others repaired by #9798, with each compiler change (#9796). Those of 8731 and 9091 take too long for that | `scripts/library-guard/root-tests.txt` |

### Acceptance criteria

- The tests of 8495, 8731, 9091 and 9121 pass.
- Programs that read missing elements through functions answer as Node does.
- Code quality: one question for "an undefined that nobody asks for", no copy of a helper.

## Result

- All tests of 8731 (24), 9091 (106), 9121 (88), 9117, 9150, 9530 and 8948 pass.
- Functions that return an element of a typed array take 600 to 700 bytes instead of 114,000 on linear memory, before
  optimization. Functions that call each other did not have this before #9554 either.
- 352 programs that read present and missing elements of eight kinds of arrays and objects through functions, methods and
  closures answer as Node does on both backends. So do 145 random class families whose constructors run `super` always,
  sometimes, twice or never.
- Loops over 2 to 39 elements whose body names their bound, as a number or as a length, run two iterations at once
  again. 50 such loops answer as Node does, and the ones that use the counter as a number stay as they are.
- `tests/helpers/sealed-claims.ts` asked `ts.isForInOrOfStatement` since PR 9743, which js2's own copy of the parser
  does not have, so the tests that use the helper threw. It asks `isForInStatement` and `isForOfStatement` now.
- Before the change for #8495, the 805 programs of `scripts/prepared-byte-identity.mts` and the six of wasm.fyi had the same
  bytes as on main.
- Wasmtime (the PyPI package of 2026-12-26) runs a WASI command with a chain of a million tail calls.

## Review

Two fresh readers. The first tried several thousand programs on the results of functions and found no wrong answer that
main does not give too. Repaired since: no test noticed when a bare `return;` was ignored, and the look at a variable's
initializer was written a second time. A `var` that starts with itself counts as a number now. Early reads were never
part of the answer, and a test shows that they give undefined. This part has landed with PR 9637 since.

The second compared 53 programs around `super` with Node: all right, seven of them wrong on main. Repaired since: a name
and two comments that said less or more than they should. A class whose constructor only throws, as abstract ones do, no
longer counts as sealed, which costs nothing, since it has no instances.

A third reader looked at the change for #8495 alone: about 2,100 random programs and 60 written ones agree with Node, and
no test read a length that the bound names too. One does now, and two comments say what the body may read from the test.
