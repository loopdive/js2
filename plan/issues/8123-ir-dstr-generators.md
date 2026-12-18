---
id: 8123
title: "Prepared IR path: sync generator function expressions (the iterables of the destructuring tests)"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8038, 7874, 8113, 8115]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-17 (#8123): +7 lines net (+14, -7 for `heldType`, moved to closure-captures.ts).
  # `lowerGeneratorClosureStart`, the host of `generator-closures.ts`, needs from-ast's private
  # `lowerStatementList`, `lowerMutableParameterStorage` and `functionObjectLoweringHost`, so it sits beside
  # `liftClosureBody`, its one caller; the walk over the entry and the body unit live in `generator-closures.ts`.
---

# #8123 — sync generator function expressions on the Prepared path

## Problem

The ES2015 destructuring tests (`language/**/dstr/**`) build their iterables with generator function expressions:
`var iter = function*() { iterCount += 1; }();`, `var gen = function*() { yield; }`, `xGen = function* x() {}`. A
`function*` declaration has run on the Prepared path since #8038, but a generator expression has no all-dynamic
closure contract (`allDynamicClosure`), so from-ast refuses the whole program with `closure must have a return type
annotation (<module-init>)`.

Measured on main `90d4304f6` (2026-12-17): of the 4,274 ES2015 `dstr` files (`/home/user/lanes/es2015.txt`), 1,092
name a generator; a seeded 300-file sample of them (`.tmp/sample.txt`, `shuf --random-source=<(yes) -n 300`) passes
40. The largest refusal is the generator expression: 81 of the 300 (`closure must have a return type annotation
(<module-init>)`), then class generator methods (43, another lane), the generator producer's body limits (11),
module-init closure bindings (13) and frame values of non-scalar type (#8038 gate 3, ~8).

## Implementation Plan

- **Admission** (`source-dynamic-contracts.ts`, `allDynamicClosure`): a sync generator function expression
  (`isSyncGeneratorFunction`, `generator-selection.ts`, which `isSyncGeneratorDeclaration` now specialises) gets the
  all-dynamic closure contract. Generator methods and async functions keep their refusal.
- **Lowering** (new `src/ir/generator-closures.ts`, called from `liftClosureBody` in place of the body statements):
  the closure stays an ordinary closure, so its call runs FunctionDeclarationInstantiation exactly as every dynamic
  closure does (parameters, patterns, defaults, captures, `this`), at the call, before the generator object exists.
  It then returns `body(F, ...entry)`: a derived generator function (`liftFunction`) whose parameters are the function
  object `F` and the value of each entry binding (a slot binding is re-stored in a slot of the body unit). The body
  unit emits `gen.start(F)` and lowers the statements. A named expression's own name is `F` in the body.
- **Refuse at the lowering, never at build** (`generator-closures.ts`, `unframedBody`): right after the body unit is
  lifted (`liftSourceBody`, `lifted-helper-function.ts`), the build's own checks run on it with its types in carrier
  form (`inCarrierTypes`, `program/dynamic-carrier-types.ts`, which the legalization now builds its result with): the
  generator producer (`prepareLinearSuspendingIrFunction(…, GENERATOR_SUSPENSION)`, as
  `runtime-program-producers.ts` runs it) and the native frame's scalar rule (`isFrameScalar`, extracted from
  `scalar` in `program/prepared-async-frame-layout.ts`) over every plan value, the entry's parameters included. A
  body either refuses (a `yield` in an `if` or a loop, a `throw`, a string, Boolean, closure or cell value: a hoisted
  function declaration, an inner closure, `this`) makes the closure the run-time abort, as main made the enclosing
  function one, instead of failing the whole program at build.
- **Function objects and realm** (`function-object-lowering.ts`, `source-plain-objects.ts`): the expression's function
  object has the generator constructor kind (own `prototype`, no [[Construct]]) and the program holds the generator
  family, through the same `isSyncGeneratorFunction`.
- **Refused by name** (a run-time abort body of the closure): the arguments object, an entry binding the frame
  cannot hold (a captured cell), and the bodies above. Frame values of type string / Boolean stay #8038's gate 3.
- **Reuse:** `liftClosureBody`'s entry, `liftSourceBody` (the core `liftFunction` now delegates to),
  `lowerMutableParameterStorage`, `heldType` (moved from from-ast to `closure-captures.ts` so the new module can call
  it without a cycle), `functionObjectDynamicValue`, the generator producer and frames of #8038. No second closure
  entry, no second generator lowering, no copy of the producer's or the frame's checks.
- **Acceptance.** Correctness: `tests/issue-8123-ir-dstr-generators.test.ts` agrees with Node (laziness, entry at
  the call, defaults, written parameters, pattern errors at the call, own name, per-evaluation `prototype`, no
  [[Construct]], receiver) and pins both refusals; same-base census of the 300-file sample with no pass → not-pass;
  the 1,200-file ES5 guard with no pass → not-pass. Code quality: one new module beside `generator-selection.ts`,
  from-ast grows only by the host; one generator predicate for declarations and expressions.

## Result

Same-base census (`prepared-census.mts --harness real --jobs 1`), the 300-file sample, on the final code merged with
main `b98475422` (2026-12-17) against that main:

| base `b98475422` | branch | won | lost |
|---|---|---|---|
| 40 | 92 | 52 | 0 |

Remaining in the sample after this change: class generator methods (43), the generator producer's limits (a
top-level `throw`, a `yield` inside an `if` or a loop), `yield` as an expression inside a pattern or a for-of head,
frame values of type string / Boolean (#8038 gate 3), generator methods in object literals, class parameter rest
patterns, catch parameter patterns. Four files that failed on main now fail at build instead of at run time or at
another refusal: in three, a `function*` declaration (`f`) whose parameters hold generator expressions is now lowered
whole, so #8038's own build checks of that declaration refuse it; in one, a module global of type string. A declaration
refusing at build is #8038's existing behaviour, not this change's.

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, final code merged with `b98475422`) against
`/home/user/lanes/w9/s5-base.jsonl` (main `90d4304f6`): 989 → 989, 0 pass → not-pass.

`tests/issue-7354-fa-function-values.test.ts`: its "a generator" contract row is now an async generator row. Its rows
that were red on main `90d4304f6` (a parameter default or a pattern has had the all-dynamic contract since #7926) now
expect that signature, beside a sync generator expression's; the rows that need a literal without the contract use a
rest parameter.
