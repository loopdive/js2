---
id: 8540
title: "Prepared: Atomics over the integer TypedArrays (ES2017)"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: atomics
es_edition: ES2017
goal: ir-full-coverage
depends_on: [8365]
related: [674, 1354, 7978, 7979, 8070, 8365, 8378, 8510]
assignee: "ttraenkler/session-f"
loc-budget-allow:
  # 2026-12-22: +4 lines: the Atomics row and its selectors belong in the one catalog table.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8540 — Atomics on the Prepared path

## Problem

The realm of the Prepared path has no `Atomics`: a program that names it does not compile. 209 ES2017 files of test262
are under `built-ins/Atomics/` (`scripts/test262-edition-scope.ts`, test262 b363f29d3c43); 0 pass on main eb67fb97
(2026-12-22, IR path, standalone). 42 of them need `$262.agent`, that is a second thread, and stay open here. The 61
`bigint` files are ES2020 and wait for BigInt64Array.

## Implementation Plan

### Decision: IR steps over contracts the realm has

A program of the Prepared path is one agent, so an operation nothing can interrupt is atomic. Each function is
therefore the specification's steps in the IR, over contracts the TypedArrays already have (element type, count, Get,
Set, bounds). No new runtime contract, no new body.

- Read-modify-write: Get the element, combine it with the operand, Set. ToInt32 of both operands and the element
  write's own modulo give the result for every integer type.
- `compareExchange` compares the element's bits: the difference of the old value and `expected`, masked to the
  element's width, is 0.
- `wait`: no other agent can wake this one. A value that differs is "not-equal"; a finite timeout is "timed-out" at
  once, since the realm's clock stands still (`FROZEN_CLOCK_TIME`) and no program can tell; a wait without a timeout
  would never end, so it is the run-time abort, by name.
- `notify` converts its arguments and answers 0: nobody waits.

### Structure

| Module | Change |
| --- | --- |
| `src/shared/contracts/atomics-methods.ts` (new, beside `reflect-methods.ts`) | the functions with `length` and requirements, the catalog row |
| `native-realm-catalog.ts` | the row, by `plainObjectRows`; selectors appended at the end |
| `builtin-prototype-keys.ts` | the plain object's family `atomics`; its name keeps its place among the provided globals |
| `source-plain-objects.ts` | the family brings `typedArray`, whose contracts the functions call |
| `dynamic-atomics.ts` (new, beside `dynamic-reflect.ts`) | the algorithms, keyed by name |
| `dynamic-prototype-methods.ts` | `REALM_OBJECT_ALGORITHMS` takes both tables, Reflect's and this one |
| `dynamic-number-steps.ts` | ToIntegerOrInfinity, on the truncation it has |
| `builtin-method-algorithms.ts` | the type of a built-in's algorithm, which six modules spelled |
| `dynamic-builtin-call.ts` | a call through a value reads four arguments where the program holds Atomics |

ValidateIntegerTypedArray and ValidateAtomicAccess are one function each, for every function but `isLockFree`; the six
read-modify-write functions are one algorithm with an operation each.

`waitAsync` (ES2024) and `pause` (a proposal) are listed as keys the realm does not model.

### Acceptance criteria

- Correctness: the 167 files without `$262.agent` pass, or the file and its other blocker are named below.
- Agreement with node: `tests/issue-8540-prepared-atomics.test.ts` compares every function on every integer type, the
  order of conversions, the TypeErrors and RangeErrors, and `wait`.
- Quality: no runtime body; no algorithm per read-modify-write function; a program without `Atomics` compiles to the
  same bytes as before.

## Result

2026-12-22, test262 b363f29d3c43, official runner, `TEST262_COMPILER_PATH=ir`, standalone, compile limit 90 s, the 167
files of `built-ins/Atomics/` that do not use `$262.agent`:

| | main eb67fb97 | this change |
| --- | --- | --- |
| pass | 0 | 163 |
| fail | 167 | 4 |

| Files | Blocker |
| --- | --- |
| `load/non-shared-bufferdata.js`, `store/good-views.js` | the harness calls `Array.prototype.splice` (#8518) |
| `prop-desc.js` | `Object.getOwnPropertyDescriptor(this, "Atomics")` of the global object is not modelled; `Reflect` aborts alike |
| `wait/cannot-suspend-throws.js` | for a host whose agent cannot block (`CanBlockIsFalse`); this one answers "timed-out", which the other `wait` files need |
| 42 more, not run | `$262.agent`: a WasmGC program has no second agent, and its arrays cannot be shared with one |

Beside these, three files outside the folder pass, but compile close to the runner's 30 s limit here and timed out in a
run with two workers (2026-12-23, head `0e5ae2ba`): the `typedarray-arg-set-values-diff-buffer-*-sab.js` files of
`TypedArray/prototype/set/`. Their time is the compiler's, for programs with every TypedArray constructor (#8657).

The agent files stay open for these reasons (reasoning, not a measurement); the decision is the project lead's:

- Wasm has no instruction that starts a thread: a host must.
- The buffers are WasmGC arrays, which today's engines cannot share between threads. Only linear memory can be, so a
  shared buffer would need a second representation there. #8510 plans threads the program does not see, not this.
- `$262.agent.start` takes source text, so each agent also needs `eval` in a realm of its own.
- The test runner's `$262.agent` throws "agent unsupported".

A call through a value read three arguments of a built-in at most; `Atomics[name](a, i, v, t)` needs four.
