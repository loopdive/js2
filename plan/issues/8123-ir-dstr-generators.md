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
  # 2026-12-17 (#8123): +12 lines. `lowerGeneratorClosureStart`, the host of `generator-closures.ts`, needs from-ast's
  # private `lowerStatementList`, `lowerMutableParameterStorage` and `functionObjectLoweringHost`, so it sits beside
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
  unit emits `gen.start(F)` and lowers the statements. Its parameters are carrier values only, so the generator
  producer and the native frame plan take it unchanged, as they take a `function*` declaration; no closure reference
  ever enters a frame. A named expression's own name is `F` in the body.
- **Function objects and realm** (`function-object-lowering.ts`, `source-plain-objects.ts`): the expression's function
  object has the generator constructor kind (own `prototype`, no [[Construct]]) and the program holds the generator
  family, through the same `isSyncGeneratorFunction`.
- **Refused by name** (a run-time abort body of the closure): the arguments object, and an entry binding the frame
  cannot hold (a captured cell). Frame values of type string / Boolean stay #8038's gate 3.
- **Reuse:** `liftClosureBody`'s entry, `liftFunction` (which now lets a fill that lowers a source body end the block
  itself), `lowerMutableParameterStorage`, `functionObjectDynamicValue`, the generator producer and frames of #8038.
  No second closure entry and no second generator lowering.
- **Acceptance.** Correctness: `tests/issue-8123-ir-dstr-generators.test.ts` agrees with Node (laziness, entry at
  the call, defaults, written parameters, pattern errors at the call, own name, per-evaluation `prototype`, no
  [[Construct]], receiver) and pins both refusals; same-base census of the 300-file sample with no pass → not-pass;
  the 1,200-file ES5 guard with no pass → not-pass. Code quality: one new module beside `generator-selection.ts`,
  from-ast grows only by the host; one generator predicate for declarations and expressions.

## Result

Same-base census (`prepared-census.mts --harness real`), the 300-file sample:

| base `90d4304f6` | branch | won | lost |
|---|---|---|---|
| 40 | 92 | 52 | 0 |

Remaining in the sample after this change: class generator methods (43), the generator producer's limits (a
top-level `throw`, a `yield` inside an `if` or a loop: 40), `yield` as an expression inside a pattern or a for-of head
(11), frame values of type string / Boolean (#8038 gate 3: 36), and 29 others (generator methods in object literals, class parameter rest patterns, catch
parameter patterns, …).

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files) against `/home/user/lanes/w9/s5-base.jsonl` (main `90d4304f6`):
989 → 989, 0 pass → not-pass.

`tests/issue-7354-fa-function-values.test.ts`: its "a generator" contract row is now an async generator row, plus a
row that a sync generator expression has the contract. The pre-push hook runs the file whole, so its four rows that
are red on main `90d4304f6` (a parameter default or pattern has the all-dynamic contract since #7926) are pinned as
`it.fails` with a dated reason.
