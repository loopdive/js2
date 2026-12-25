---
id: 9260
title: "Prepared IR path: every inner function makes the compiler read the whole function around it again"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: closures
goal: ir-full-coverage
sprint: current
related: [1058, 6992, 7014, 7354, 8489, 8490, 9223]
assignee: "ttraenkler/typescript-compile"
---
# #9260 — one table of a function's writes for all functions inside it

## Problem

The parser of TypeScript 5.9.3 is one function with about 500 functions inside, its type checker one with about 3,000
on 50,000 lines. Lowering each inner function walked the body of the function around it, to find who else writes the
captured variables. In a 15 s profile of the parser's compile (2026-12-25, main `360a414d6` with PRs 9062, 9086 and
9098), this walk (`collectOuterWrites`) took 9.4 s.

A second repetition, in the same profile's predecessor 3.8 s of 20 s: each lowered call asked ten conversion plans
(`String`, `Number`, `parseInt` ...) whether their standard library declarations are still the standard library's.

## Implementation Plan

- `src/ir/bindings/const-binding-writes.ts` holds a table per scope of who writes which name. It keeps the writing
  identifiers now, not only their names, and every declaration. `writtenOutside` asks it for one name.
- `src/ir/functions/closure-captures.ts`: `outerWrites` asks per captured name. Its own walk goes.
- `src/frontend/builtins/prepare-number-conversion.ts`: only an admitted call asks whether the library is still
  current. Whether the call was admitted is asked first.

Acceptance: the same bytes for every program; no walk of an outer body per inner function. Code quality: one table of
writes, no second walk that collects the same.

## Result

- A function with 800 functions inside that share two written variables: 10.2 s instead of 16.6 s, same bytes.
- 805 of 805 programs of `scripts/prepared-byte-identity.mts` are the same as on main.
- `tests/issue-9260-writes-around-inner-functions.test.ts`: nine functions same as Node. The 20 tests of #8489 pass.
- One program more compiles: `(x) => () => { function g() { var x = 5; return x; } return x + g(); }`. The old walk took
  the closure for the code around it, where it is all that the outer arrow does, and refused it.
