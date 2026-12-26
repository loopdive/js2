---
id: 9391
title: "Prepared path: the calls and operations of a function are read once"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [7380, 8538, 9187, 9210, 9375, 9465]
---

# #9391 — the calls and operations of a function are read once

A child of [8538](8538-prepared-compile-time.md) and the first part of the function summaries that
[9375](9375-rebuild-only-what-changed.md) needs.

## Problem

Measured 2026-12-25 on main `cce16e7da`, 4 cores, self-checks off, second compile in one process: of 30 s for Acorn,
about 2.5 s went into some fifteen whole-program steps that each walk over every instruction of every function, only to
find its calls and closures. Two of them carried the same collector twice, for async and for array callables.

## Implementation Plan

1. **One analysis**, `src/ir/analysis/function-contents.ts`, next to `dominance.ts` and in its shape: a function of the
   IR function, kept by its identity, because a pass answers a new function where it changes one. It walks once over the
   blocks and the semantic async states, and answers the callables in program order with their place, and the
   instructions of one kind.
2. **Its users**: population, runtime callables, runtime manifest, number format owners, RegExp literals, the acceptance of
   a complete program, the check for physical providers, the number box gap, intrinsic preparation, async and array
   callables. The last two share `collectCallableDemands`.
3. **Self-check**: with `JS2WASM_VALIDATE_PREPARED=1` every question reads the function again and compares instructions, callees
   and places. The search for
   holes and cycles in executable bodies, which only another module of the compiler can cause, runs with that switch only.

Left as they are: `native-realm-requirements.ts` (blocks only, without async states), `program-number-buffers.ts` and
`native-promise-resources.ts` (its other half reads the runtime states, with one walk for both),
`program-physical-plan.ts` (the order of their rows follows all kinds together), `runtime-demands.ts` (one walk already).

### Acceptance

- The emitted bytes do not change.
- Quality: one module of one concern, no walk for calls beside it in the steps named above, the second collector is gone.

## Result

- The outcome is equal on all 805 programs of `scripts/prepared-byte-identity.mts`, against main `552b9ba5a` and again, with the newest
  main merged, against `52fd9a9e8`.
- Second compile in one process, three interleaved runs each, against the same main: Acorn 21.8 to 20.5 s (21.1, 22.6,
  21.8 and 20.8, 21.1, 19.6), a program that prints one object 7.4 to 6.8 s (7.3, 7.4, 7.4 and 7.0, 7.1, 6.4).
- `tests/issue-9391-function-contents.test.ts`: order, places, async states, one read, a function changed in
  place in four ways, bodies that cannot run, and the number formatter as a closure.

- `website/public/packages/*.json` is now ignored by prettier: a merge commit laid these generated files out again.

Next: the steps that filter the list of all string values (`native-string-value-demands.ts`) once per question.
