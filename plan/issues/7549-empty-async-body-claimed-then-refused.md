---
id: 7549
title: "IR claims an empty `async` function body annotated `Promise<void>`, then from-ast refuses it: compile error"
status: ready
sprint: Backlog
created: 2026-11-26
updated: 2026-11-30
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ir
goal: backend-agnostic-ir
related: [7533]
---

# #7549 — empty `async` body: claimed at select, refused in from-ast

## Problem

`export async function f(): Promise<void> {}` fails to compile on the default target and on `--target standalone`:

```
IR path failed for f: ir/from-ast: Phase 1 expects at least 1 statement in f [IR-FALLBACK]
```

The result is `success: false`. With `experimentalIR: false, disableIrFirst: true` the program compiles and `f()`
resolves to `undefined`. The selector claims the unit and from-ast then refuses it, which breaks the rule "refuse at
select, never claim then withdraw". Found while planning #7533.

## Reproduction (2026-11-26, `origin/main` `a9cdc8857a`, both targets)

| Program | Result |
| --- | --- |
| `export async function f(): Promise<void> {}` | compile error (above) |
| `export async function f() {}` | ok (refused at select, legacy) |
| `async function g(): Promise<void> {} export function f(): number { g(); return 1; }` | ok (both refused at select) |
| `export const f = async (): Promise<void> => {};` | ok |
| `export function f(): void {}` | ok (IR-emitted) |
| `export async function f(): Promise<void> { return; }` | ok (IR-emitted, resolves `undefined`) |
| `export function* g() {}` and `export async function* g() {}`, annotated or not | ok (refused at select; not affected) |

## Root cause

In `src/ir/from-ast.ts` `lowerFunctionAstToIr` (~L1958–1964) an empty body is accepted only for constructors and for
`emptyVoidBody = returnType === null && !isAsync && !isGenerator`. An async function whose IR return type is `void`
fails that test, so `demoteToLegacy("body-shape-rejected", …)` runs, after the selector has already claimed the unit.
It was not traced why the unannotated `async function f() {}` is refused at select instead.

## Implementation Plan (draft; not yet reviewed)

Option (a): lower the empty async body instead of refusing it. This raises IR coverage, and the `return;` form
already lowers. It is preferred over refusing at select.

- **Module:** `src/ir/from-ast.ts` `lowerFunctionAstToIr`.
  - Let the empty-body test accept async functions with a void result, and terminate them with the same implicit return
    that `emptyVoidBody` uses: `terminateImplicitSourceReturn(cx, [])` at ~L2077.
  - Do not add a new branch.
- **Probe on a9cdc8857a**, in scratch, with the guard removed and `lowerStatementList(stmts, cx)` used for every body:
  - `annotatedEmpty` is IR-emitted with no post-claim errors and resolves `undefined` on gc and standalone;
  - nothing else in the 17-program probe changed;
  - the 13 playground examples had no hard failures.
  - That probe was broader than the planned change (it dropped the `emptyVoidBody` distinction for every function), so
    the planned narrow change must be measured on its own.
- **Tests:** `tests/issue-7549-empty-async-body.test.ts`, run on gc and standalone. Assert:
  - success;
  - `f()` resolves `undefined`, read with `setInstance` and `wrapCompiledExports`;
  - the IR outcome is `emitted`;
  - `irPostClaimErrors` is empty.
  - Add guard rows for the unannotated, generator and value-returning forms.
- **Not the same seam as #7533:** that one is the async runtime guard and the native-target predicate; this one is
  from-ast body lowering. It gets its own PR.

## Acceptance criteria

- The first table row compiles on both targets and resolves `undefined`, and no unit is claimed then refused.
- JS-environment bytes are identical except for programs with an empty async body annotated `Promise<void>`, which
  failed to compile before.
- **Code quality:** the change extends the existing empty-body test. It adds no new branch and no duplicate return
  path.

## Suspended work (2026-11-30, budget stop)

The plan above is a draft from an interrupted planning run and has had no plan review. **The measurements are on
`a9cdc8857a`, not current main (`2ddf6539f9`).**

Not done:
- the test262 and equivalence corpus counts of affected programs;
- tracing why the unannotated form is refused at select.

To resume:
1. Re-measure the repro on current main.
2. Finish the plan and get a plan review.
3. Then implement.

The claim on the issue-assignments ref (`ttraenkler/c-lead-s1`) can be released or re-taken.
