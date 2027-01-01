---
id: 10942
title: "Closures in methods and in programs of several files take direct calls"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9173, 9799, 10847]
layer-budget-allow-middle:
  count: 11
  reason: "2027-01-01: the proofs can come from one file or from the flow over all files, so each of the two has to be named and passed on with the files that it answers for"
---

# #10942 — Closures in methods and in programs of several files

## Problem

`known-closures.ts` (#9173) gives a closure whose every call it follows a form of its own, with numbers as numbers, and #10847
calls it directly. Two large groups of closures had none:

1. An arrow function that reads `this` or `arguments`. `ignoresItsCall` refused it, as it refuses a function expression that
   reads them. But an arrow function reads those of the code around it, so its call cannot change them. Callbacks in methods
   (`this.items.forEach((item) => this.add(item))`) are of this kind.
2. Every closure of a program of several files. `provenTypes` asks the object flow over one file, which takes its file for the
   whole program, and gives up where a second file does more than pass values.

## Implementation Plan

- `ignoresItsCall` (`src/ir/functions/constant-callees.ts`) asks an arrow function nothing about `this` and `arguments`.
- `provenTypes` (`src/ir/functions/proven-types.ts`) takes `ProofFlows`: who analyses a file, and who a program of several
  files. The second is the whole-program flow (#9782) that the types of the program come from anyway
  (`src/compiler/prepared-source-analysis.ts`, `wholeProgramFlow`, one function for both uses). It answers for the files that
  it knows all about.
- `knownClosures` and `withTailCalls` take the files of that flow instead of one source.
- Code quality: one result type (`ProofFlow`) for both analyses, and no second walk over the files.
- Done when closures in methods and across modules have direct calls, and programs that change a built-in, replace an exported
  function, import each other or call too early answer as in the JS engine.

## Result

Milliseconds on V8 (Node 25, best of six, 2027-01-01, base #10847):

| program | before | after | the JavaScript in V8 |
| --- | --- | --- | --- |
| a method that sums 1,000 numbers with `this.each((x) => { this.sum += x; })` and a loop over `(x) => x * by + this.sum` | 214 | 131 | 90 |
| two files, `pipe(area, grow)` and two imported arrow functions in a loop | 1,081 | 579 | 117 |

The second program gains only with a class in it: without one the whole-program flow does not run over several files. In one
file the same code takes 519 ms.

`tests/issue-10942-arrow-functions-of-methods.test.ts` (28 rows), `tests/issue-10942-closures-over-several-files.test.ts`.
