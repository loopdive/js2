---
id: 8658
title: "Keep `this` an argument when two function families would get the same signature"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
sprint: current
parent: 7684
related: [7772, 7981, 7996, 8538]
---

# Keep `this` an argument when two function families would get the same signature

## Problem

`liftInvocationContext` (7772) turns the global variables that carry `this`, the argument count and the extra
arguments of a call into arguments, for the functions that need them. Later passes read `this.x` fast only from that
form (`savedReceiver` in `receiver-helper-sites.ts`).

An added argument can make two function types equal. If the functions of two arguments need `this` and those of three
do not, both become a type of three. The pass then returns the module unchanged, so the whole program keeps `this` in
a global variable.

Example: `C.prototype.compare = function (first, second) { this.part; … }` in a program that also holds any function
of three arguments that never reads `this`.

Measured on 2026-12-22, main `2160309141`, one compile each: 4 of 6 programs hit it (`TypedArray/prototype/reverse/name.js`,
`Array/prototype/slice/create-species.js`, `Object/defineProperty/15.2.3.6-4-100.js` and a short program with the assert
harness). A Temporal test and Acorn, in full and cut to 1,000 and 2,500 lines, do not.

`tests/issue-7981-prepared-receiver-layout.test.ts` has been failing for this since 8170 (bisected). The queue does not
run that file.

## Implementation Plan

- **New module `invocation-families.ts`** beside the two others. It takes over from `invocation-context.ts` the
  extension of the types and the check that they stay distinct, and adds the cure: where two families would get the
  same type, both get the union of their arguments. Equal additions keep unequal types unequal. Masks only grow, so
  the search ends.
- **A family whose types may not change** (an exception tag, a block type), or one that differs only by its nominal
  group, still ends the pass, as today.
- **`invocation-context-plan.ts`** asks it after it knows what each family needs, and derives the functions' arguments
  from the answer.
- **A call through a function value** passes the default for an argument its family got only for this reason, as a
  direct call already does (`pass(required, semantic)`). So no caller needs `this` that did not before.
- No second mechanism: the padding of single functions of 7772 is reused.

## Acceptance criteria

1. The program of `issue-7981` "keeps argument views separate" has its fast reads again and the test passes unchanged.
2. A test with a family of n arguments that reads `this` and one of n+1 that does not: `this` is an argument, and the
   program answers as node does, also for the argument count and extra arguments.
3. A program without a collision is byte-identical. The ordinary pipeline is byte-identical.
4. Run time of a loop over methods with such a pair before and after; compile time and bytes of the six programs.
5. Code quality: the check and the cure stand in one place; `invocation-context.ts` gets shorter.
6. `issue-7996` follows the helper's new name (8204; the number of slow lookups did not change). The third failing
   test, `issue-7981` "direct Get alone", is explained and cured or handed on.
