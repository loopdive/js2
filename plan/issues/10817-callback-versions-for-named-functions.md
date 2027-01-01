---
id: 10817
title: "Versions of functions also for callbacks passed by name, tested first or handed on"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [10790, 10780, 9805, 10433]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 215
  reason: "2027-01-01: which parameters are only called or handed on, and which reads of a variable answer a declared function, are two new questions, each in a module of its own; the pass that uses them replaces its first form."
---

# Versions of functions also for callbacks passed by name, tested first or handed on

## Problem

#10790 gives a function a version for the function literal that a call passes, if the function only calls it. The helpers of the TypeScript
compiler do a little more, so they got none:

```js
function some(array, predicate) { if (array !== undefined) { if (predicate !== undefined) { for (…) if (predicate(array[i], i)) return true; … } } }
function binarySearch(array, value, keySelector, keyComparer) { return binarySearchKey(array, keySelector(value), keySelector, keyComparer); }
binarySearch(types, type, getTypeId, compareValues);
```

Counted in tsc 5.9.3 (2027-01-01, main c8fd64c1f8): 147 parameters that are only called, tested and handed on, with a call in
a loop. Calls pass 808 literals, 250 functions of the module and 505 local declarations for them. When tsc checks very large types, these
helpers, the dispatcher and the callbacks are about a quarter of its time.

## Implementation Plan

- `src/ir/analysis/called-parameters.ts` (new): which parameters a function only calls, asks what they are, or hands on to another such
  parameter, and whether a loop calls them.
- `src/ir/passes/named-functions.ts` (new): which reads of variables answer the function of a declaration. For module variables: the module's
  start stores `undefined` and then the function before any code runs, and nothing else stores there, neither the program nor the host. For
  captured variables: `ClosureUses` proves it already (#10433); it answers the reads now instead of only whether the owner has one.
- `src/ir/passes/callback-versions.ts`:
  - one version per function and the callbacks for it, for all known arguments of a call at once, shared by all calls with the same ones;
  - `f !== undefined`, `f ? …`, `typeof f === "function"` become constants in it (`answerForFunction`, which `scalar-records.ts` uses too);
  - a declaration without captures needs no argument; one with captures is passed as its closure, and the version calls its function directly;
  - a version calls the versions of what it hands on, and passes functions itself, for which there are versions again;
  - the limit counts instructions instead of versions: 4,800 per function or 1 % of the program, counted for a helper that a version hands on to as well.
- No version: the callback reads how it was called, also where the value of a declaration only calls the function that does; it has more
  parameters than the call has arguments; the helper is a closure itself.

Code quality: each question in one module, no second copy of `ClosureUses`, one way for literals and named functions.

Acceptance: the answers of the JS engine on both backends, `some` and `binarySearch` faster, no loss in the speed guard.

## Result

ns per element or step, best of three runs on 2027-01-01, native x64, in a program with wide records and a proxy as tsc has them:

| case | before | after | the same by hand |
| --- | --- | --- | --- |
| `some(list, (t) => t.id === id)` | 18.9 | 12.3 | 8.8 |
| `binarySearch(list, value, getTypeId, compareValues)` | 31.1 | 23.8 | 18.8 |

In tsc 1,448 functions are made, 209,000 of 4.3 million instructions (5 %); the pass takes 5 s of a compile of about 20 minutes.

An independent review ran about 70 programs on both backends without a wrong answer. Its findings are fixed: the limit could be passed by
handing on, a callback handed on beside a literal got half a version, and two modules had the same test.

Tests: `tests/issue-10817-named-callbacks.test.ts`, `tests/issue-10790-callback-versions.test.ts`.
