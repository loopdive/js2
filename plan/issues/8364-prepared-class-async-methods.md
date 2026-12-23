---
id: 8364
title: "Prepared IR path: class async methods as coroutine units (§15.8, §27.7)"
status: done
assignee: ttraenkler/claude-es2018-async
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
depends_on: [8333]
related: [8333, 8124, 7840]
# 2026-12-22 (#8364): lowerFunctionAstToIr +2: the constant `answersFrame` its three questions share and the one extra
# argument (`!isGenerator`) of the frame start it already calls; the decision itself is `isClassFrameMethod` in
# async/generator-selection.ts.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
# from-ast.ts: those lines and one import; the other growth against main is #8333's. early-errors/node-checks.ts +6: the
# missing early error of an `async` accessor, one rule beside the accessor rules it belongs to.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/compiler/early-errors/node-checks.ts
---

# #8364 — class async methods on the Prepared path

## Problem

A class with an async method is refused at select: "class C has an async method, which the Prepared path does not
define yet" (`memberRefusal`, `src/ir/classes/prepared-class-refusals.ts`). In the official IR run on main `16b7a835`
(2026-12-21) that text stops 1,034 files of the ES2018 async-iteration cluster; all but a handful of those are async
**generator** methods, which stay refused here (they need the async generator object family). The plain async
methods are ES2017's `language/{statements,expressions}/class/async-method*` and the class shapes of the for-await-of
tests.

Depends on #8333 (the coroutine and Await driver); this branch is based on its branch.

## Implementation Plan

A class method is a unit of its own (#7840); a generator method leads with its function object and ends in the frame
start (#8124). An async method is the same unit shape with the coroutine flag:

- `src/ir/async/generator-selection.ts`: `isClassGeneratorMethod` becomes `isClassFrameMethod` (a class generator
  method or async method), the one predicate for "leads with its function object and answers its frame's object".
  Its three users (`leadingFunctionObject` in `generator-closures.ts`, `classMemberContract` in `class-values.ts`,
  `lowerFunctionAstToIr`) ask it; no second predicate.
- `src/ir/from-ast.ts`, `lowerFunctionAstToIr`: the existing `lowerGeneratorClosureStart` call takes the coroutine
  flag for a frame method that is no generator. No new lowering.
- `src/ir/classes/prepared-class-refusals.ts`: the refusal narrows to "an async generator method". What #8333 refuses
  in a coroutine is refused here at select, before the member is claimed: a parameter binding that can throw
  (`asyncEntryCanThrow`, now one predicate in `generator-selection.ts` for the closure and the class member) and a
  `for await`.

- `src/compiler/early-errors/node-checks.ts` (review finding, 2026-12-22): `async get x() {}` and `async set x(v) {}` are
  no MethodDefinition (§15.4), but TypeScript parses them as accessors with a modifier. The select refusal had hidden
  that for classes; object literals accepted it already. One early error covers both, on every pipeline.

Reuse: everything of #8333 and #8124. Code-quality acceptance: no second class-method arm and no second
"can throw" test; the diff under `src/` is a renamed predicate with its call sites, and the refusals.

**Acceptance**

- `tests/issue-8364.test.ts` prints as node: instance, static, computed-key and class-expression async methods; `this`
  across an `await`; a rejection; the method's function-object shape (`length`, `name`, no `prototype`, no
  [[Construct]]);
- the two select-refusal tests that pinned "has an async method" pin the async generator text instead;
- no lost pass on the guard sample of #8333.

## Result

Measured 2026-12-22 with `scripts/ir-census/prepared-census.mts --harness real --jobs 2` on frozen trees, base
`6423d278f3` (#8333's branch) against head `72738e1701`; the head then merged #8333's last commit, which only moves
selector numbers.

| files | base pass | head pass | lost |
|---|---|---|---|
| 120 of the 274 `class/**` async-method files of test262 | 0 | 12 | 0 |
| 350 related files (126 negative tests are skipped by the census) | 224 | 224 | 0 |
| 160 further passing files | 160 | 160 | 0 |

The other 108 class files are stopped by something else in the same class: a field (45), a private name (43), a
parameter default or pattern (10), and single cases. None of the 3,396 files of the async-iteration cluster depends on
this step alone; it is what the async generator methods build on.

**Refused only at build, so the whole program stops** (inherited from #8333's frame): a parameter or local that a
closure captures and that is written later, a hoisted inner function, and an arrow held across an `await` ("its frame
cannot hold value …"). #8348 (PR #8418) lifts exactly these in the shared generator frame.

**Silent gap, inherited** (#8368): an async method's prototype is `Function.prototype` instead of
`%AsyncFunction.prototype%`, so `Object.prototype.toString.call(C.prototype.m)` answers `[object Function]`.
