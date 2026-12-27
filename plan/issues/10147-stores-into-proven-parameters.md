---
id: 10147
title: "IR: a parameter proven to hold numbers takes every number stored into it"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: typed-arrays
es_edition: multi
goal: core-semantics
related: [8886, 9268, 9554, 10104]
assignee: "ttraenkler/faster-equivalents"
origin: "Found by random programs for issue 10104"
---

# #10147 — Stores into parameters that hold numbers

## Problem

`const B = new Int32Array(4); function f(a) { a = a + B[2]; return a; }` compiles, and stops when `f` runs. The body of
`f` was refused: "assignment to "a" (f64) got dynamic". On main (53a619583, 2026-12-27) 20 of 32 tests of issue 9268 fail
with it. No check of the merge queue runs that file.

Two causes:

1. Since #9554 (PR 9511, found by bisection) js2's own flow types JavaScript files. TypeScript answers the left side of
   `a = v` with the type the variable takes. The flow has no value there and answered `any`, so the element counted as
   one for a user that takes anything (`vector-number-uses.ts`).
2. Where the array has a second name, it is an object of the realm and its elements are dynamic values.
   `number-parameters.ts` still proves by the source that `a + B[2]` is a number. A call converts its argument and a
   return its result to the proven type, but a store did not.

## Implementation Plan

- `checker/flow-checker.ts`: the target of a plain assignment has the type of its variable, by the same `ofBinding` as a
  declaration. `calleeOf` shares its look-up of a name (`declarationOf`).
- `shared/passed-as-proven.ts` gets the third place that converts, `isStoredAsProven` (`=` and logical
  assignment), beside the argument and the result.
  `functions/stores-into-proven.ts` converts, for `=` and `op=` alike. `refuseImplicitDynamicFlows` allows it, as it
  does the other two.
- **Acceptance.** Each kind of store, on arrays that are memory and on arrays that are objects, answers as Node does; the
  tests of 9268 pass; the 198 larger programs keep their bytes or get better; one place per rule, `from-ast.ts` does not
  grow.

## Result

- The 32 tests of 9268 pass (12 before).
- 18 of 1,400 random programs of issue 10104 stopped on main. All of them run now and agree with Node, as do 510 others.
- The 198 larger programs keep their bytes on both backends.
- `scripts/library-guard/root-tests.txt` lists the tests of 9268 and 10147, so the merge queue runs them.
