---
id: 8330
title: "Prepared IR path: async function declarations as function values, and the ES2017 async breadth"
status: done
completed: 2026-12-22
assignee: ttraenkler/sendev-async-closures
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: max
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
related: [8071, 8125, 8038, 7833, 7354]
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-21 (#8330): +10 lines. The coroutine predicate of an async declaration (its contract's result is the
  # promise object) and its hand-over to the shared seam `lowerGeneratorClosureStart`, in the function that builds
  # the declaration's entry; the walk itself stays in `generator-closures.ts`.
---

# #8330 — async function declarations as function values on the Prepared path

## Problem

#8333 (Session C, branch `claude/es2018-ir-async-iteration`) makes an async function expression, arrow or object
method a coroutine over the native generator frame, driven by the realm's Promise jobs. A top-level
`async function f() {}` is not a closure: it is a unit of its own, and three places still treat it as the typed
async function of the host lane.

Measured 2026-12-21 on main `f7a235c5be` with the CI settings (`.tmp/run.sh`, `TEST262_COMPILER_PATH=ir`, standalone,
pool 1):

| Set | Files | Pass | Run |
| --- | --- | --- | --- |
| ES2017 async language families (207) plus `built-ins/Array/fromAsync` (95, not this issue, same function values) | 302 | 87 | `basefam` |

Refusals of the 302 (first refusal per file; a refusal hides the next one):

| Count | Refusal | Owner |
| --- | --- | --- |
| 87 | `closure must have a return type annotation (<module-init>)`: an async literal as a value | #8333 |
| 32 | `module-level closure binding '…' not in module-init Slice 2 scope`: `var f = async …` | #8333 |
| 12 | `closure default parameter is outside the pure numeric subset`: an async literal with a default | #8333 |
| 10 | `closure params must have annotations`: async object methods, arrows with parameters | #8333 |
| 24 | `complete synchronous numeric or Boolean function declarations are required`: an async declaration | **this issue** |
| 7 | `method call .then(...) on externref not in slice 4`: the result of a call of an async declaration | **this issue** |
| 2 | `function … has an unresolved parameter contract`: an async declaration with a default | **this issue** |
| 24 | a class with an async method | Session C |
| 9 | a class declared in a block or function (#7842) | other |
| 8 | other (5 `Array.fromAsync` itself, 3 single) | other |

## Findings on main that this issue fixes

1. **A sync declaration whose inferred result is `Promise<number>` refuses the program.**
   `function outer() { return Promise.resolve(1); } outer();` fails on main `f7a235c5be` with "source declaration
   and prepared callable slots disagree" and "a Promise-returning presentation has no projection on this target";
   with one untyped parameter it compiles and runs. `primitiveSignature`
   (`src/frontend/function-export-signature.ts`) answers a `"promise"` result for any declaration with numeric
   parameters and a checker-inferred `Promise<number | boolean | void>`, and the presentation
   (`src/compiler/ir-program-presentation.ts`, the declaration capture) presents the unexported declaration with
   that slot, although its contract is the dynamic carrier. No row of the 302-file baseline shows it yet; every
   declaration that returns the result of an async call will.
2. **An async function object has the wrong [[Prototype]]** on the #8333 head: `Object.getPrototypeOf(af) ===
   Function.prototype`, `Object.prototype.toString.call(af)` is `[object Function]`. The catalog has
   %GeneratorFunction.prototype% (#8121) but no %AsyncFunction.prototype% (§27.7.3).

## Implementation Plan

Based on the #8333 branch once its head runs (merged into this branch, as CLAUDE.md prescribes for a branch that
depends on an unmerged PR). Nothing here changes `dynamic-async-functions.ts`, `generator-closures.ts`,
`lowerSuspension` or the async closure arm of `liftClosureBody`.

### Target structure

| Module | Change | Reuse |
| --- | --- | --- |
| `src/compiler/ir-program-presentation.ts` (declaration capture) | An unexported declaration presents primitive slots only for a primitive result; a `"promise"` result is a presentation of a host export alone. An async declaration that does not leave the program presents `slots: "none"`, as a sync generator declaration does. | the existing `hostExport` / `exportsAsValue` rule |
| `src/ir/dynamic/source-dynamic-contracts.ts` (`nativeContractLane`, `sourceDynamicResult`, the `declarationValues` predicate) | An async declaration no host calls is on the native contract lane: dynamic parameters (defaults, patterns), a dynamic result (the promise). | the generator declaration's contract (#8125) |
| `src/ir/functions/function-declaration-values.ts` (`declarationsReadAsValues`) | An async declaration always has its module home: its coroutine starts with its function object, as a generator's. One predicate for both (`isSuspendingDeclaration` beside `isSyncGeneratorDeclaration` in `generator-selection.ts`), not a second arm. | `isSyncGeneratorDeclaration`'s row |
| `src/ir/from-ast.ts` (`lowerFunctionAstToIr`, the entry near the generator arm) | On the native dynamic lane an async declaration takes the generator declaration's route with `coroutine = true`: the entry binds, the body is the coroutine's unit. The typed async route (`funcKind: "async"`, the Promise-unwrapped result) stays for a host-called declaration. | `lowerGeneratorClosureStart` (#8333's signature), `generatorHome` |

The third row was dropped after review (below): a coroutine starts from no function object, so an async declaration
needs no home.

### Stages

1. Presentation rule (finding 1).
2. Contracts, module home and the declaration entry: `async function f() {}` called by name and read as a value.
3. Measure the 302 files, then group what remains.

Finding 2 (%AsyncFunction.prototype%) is **not in this PR**. It is not a declaration matter: #8333's closures need
it alike, and the generator function's brand, which it mirrors, took three issues (#8121, #8130, #8138). The sites
that read the generator-function brand and need the async one beside it: `function-constructor-kind.ts` (a kind
bit), `functions/function-object-lowering.ts` (`constructorKindOf`), `runtime/contracts/native-realm-catalog.ts`
(the rows; `dynamicFunctionConstructor` is reusable), `ir/program/native-realm-requirements.ts`,
`dynamic-object-tag.ts`, `dynamic-function-operations.ts`, `builtin-prototype-keys.ts`,
`backend/wasmgc/resources/native-builtin-functions.ts` and the runtime bodies `builtin-function-bodies.ts`
(`sourceClosurePrototype`), `builtin-function-prototype-bodies.ts`, `hinted-data-get.ts`,
`realm-family-bodies.ts`. It needs an issue of its own.

### Open with Session C (their files)

- An error in parameter initialisation must reject the promise (§27.7.5.2 steps 2-3); on their head it throws at
  the call. A declaration's entry is `lowerFunctionAstToIr`'s, a closure's is `liftClosureBody`'s: one mechanism
  should serve both, so this issue takes whatever #8333 decides and applies it to the declaration entry.
- An async function inside a function that reads an outer local aborts at run time (the generator frame's captured
  cell, #8123). Not this issue; it bounds what the breadth stage can reach.

### Acceptance

- Correctness, `tests/issue-8330-ir-async-declarations.test.ts`, each against node on the Prepared path: a call of
  an async declaration by name and through its value; hoisting (a call before the declaration); a default and a
  pattern parameter; an error in parameter initialisation rejects; `await` in `try`/`finally` with `return`; a
  returned thenable; the job order of `await` of a native promise; no [[Construct]], no `prototype`, [[Prototype]]
  %AsyncFunction.prototype%; a sync declaration returning `Promise.resolve(1)` (finding 1). `this`, `arguments` and
  `new.target` of an async arrow are #8333's closures; they are asserted here once that head runs them (an arrow
  reading its function's `arguments` aborts on main today, also without `async`).
- No pass of the 302 files or of an ES5 sample becomes a not-pass, against a base run on the merged #8333 head.
- Code quality: no second entry walk and no second suspension lowering; the catalog rows of the two function kinds from one builder; a host-called async declaration
  compiles byte-identically.

## Result

Based on #8333 (PR 8401) at `7cb90dc9e2`, merged into this branch; it can land only after that PR.

### Runs

2026-12-22, `POOL=2`, `TEST262_COMPILER_PATH=ir`, target standalone, honest oracle, on the 302 files of the async
family (`language/**/async-function`, `async-arrow-function`, `await`, async methods, `Array/fromAsync`). Before:
run `fambase`, bundles built from this branch's merge of #8333 at `6423d278f3` without this change. After: run
`famafter`, the same tree with it. The box was shared with three other lanes.

|        | pass | compile error | fail | compile timeout |
| ------ | ---- | ------------- | ---- | --------------- |
| Before | 112  | 130           | 59   | 1               |
| After  | 124  | 103           | 72   | 3               |

No pass became a not-pass. The 12 new passes: 9 in `statements/async-function`, 3 in `expressions/await`.

15 files moved from a compile error to a run-time stop, each at a named abort and none with a wrong answer: an async
declaration whose parameter binding can throw (8, #8333's rule, below), a captured local across an `await` (2,
#8348), `arguments` read by index (2) and a direct `eval` (1), both of which a sync declaration aborts at too, and
the realm's missing `Array.fromAsync` (3). 2 files that failed before timed out compiling in the after run; both
took 16 s and 18 s in the before run, against a nominal limit of 10 s, so this is the load.

### Bytes

2026-12-22, #8333 at `7cb90dc9e2` against this branch: `scripts/prepared-byte-identity.mts`, 805 proving programs, no
difference (748 binaries, 57 same refusals); `scripts/byte-diff-corpus.mts`, sample corpus with `STRIDE=150` (410
compiles, the JS-host and WASI lanes), 336 identical binaries and 0 rows that differ.

### Tests

`tests/issue-8330-ir-async-declarations.test.ts`, against node by printed lines: a call by
name and through the value, hoisting and the declaration as its own name's value; `await` in `try`/`finally` with
`return`, a returned thenable, a rejection caught and uncaught, and the job order; finding 1; a
parameter binding that throws rejects the promise (since the merge with #8421). `tests/issue-8333.test.ts` passes on the merged head.

### What changed against the plan

- **Finding 2 (%AsyncFunction.prototype%) is not in this change.** It needs a second function-kind brand at about
  twelve sites (the catalog, the realm requirements, the backend resources and the runtime bodies that read the
  generator-function brand). That is its own issue; #8333's closures have the same gap.
- **An error in parameter initialisation** first refused by name. Since the merge with #8421 it rejects the promise,
  as for a closure: a declaration's entry goes through the same `bindFrameEntry` and `lowerFrameFunction`.
- **No constructor, no `prototype`:** not asserted here; they follow the function-kind brand of finding 2.
- A string computed in an async body before its first `await` is held by the frame and stops at #8123's limit
  ("its frame cannot hold value … of type string"), as in a generator.

### Review (2026-12-22, builtins-2)

Request changes for one hole, fixed:

- **An async generator declaration ran as a sync generator.** Three places tested only the `async` modifier.
  `isAsyncFunction` and `isAsyncGeneratorFunction` now decide, and the program is refused at compile time as before.
  Test rows: `typeof g.prototype` and a borrowed generator prototype.
- **A reassigned async declaration** (`var g = f; f = other; g()`) stopped for want of a function object its coroutine
  never reads. It now runs, and the module-home row above is gone: `function-declaration-values.ts` is as on the base.
- Left over and refused as on the base: a typed TypeScript declaration (`async function f(): Promise<number>`, a typed
  parameter).
- `Object.prototype.toString.call(f)` and `Object.getPrototypeOf(f)` of an async declaration answer as for an ordinary
  function, where the declaration was refused before: #8368 (finding 2).

### After the merge into PR 8509 (2026-12-23, 2026-12-24)

- **A declaration with a written result keeps the typed contract** (`keepsTypedAsyncContract`, asked by the contract and
  by the presentation). With the native contract it collided with the typed lowering of `async-from-ast.ts`; five
  issue-3518 test files failed. Every async declaration keeps it on linear memory, which has no coroutine.
- **`String(f)` of an async declaration answers its source text**: `emitFunctionObjectInit` left out every declaration
  with a modifier, `async` included, and the read stopped at run time.
- **A typed async function that awaits an untyped one is refused by name**, where the build threw an internal error.
- An async generator declaration runs since #8401; the test holds both programs of the review with Node's answer.
- **Three tests of other issues pinned the refusal of an async function** (#7354 U, #7489, #8587). They hold what the
  program does now: an abort body where its text cannot be lowered, no own `caller`, and an awaited optional chain.
