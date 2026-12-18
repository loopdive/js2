---
id: 8135
title: "Prepared IR path: `with` over any dynamic object (object Environment Records)"
status: done
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [4206, 7968, 7038]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-18 (#8135): +87 net lines. The `LowerCtx.objectEnvironment` field, the two hooks (expression entry,
  # statement entry) and the host adapter that hands the module from-ast's own lowerings (operand, PutValue of a
  # binding, compound/update carrier, receiver call, construct, delete helper). The mechanism itself lives in
  # `src/ir/lowering/object-environment.ts`; the old narrow `with` write slice (~40 lines here, ~170 in
  # with-statement.ts) is removed.
---

# #8135 — `with` over any dynamic object on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`) a `with` statement lowered only when its object was
an object literal whose keys are known (`closedWithEnvironment`), or when its body was a narrow list of writes
(`preparedWithWrites`). Every other ES5 file using `with` refused (`with statement …`), and the checker gives an
identifier inside a `with` body no symbol, so bindings, captures, hoisting and implicit globals all lost track of
names used there.

## Measurement (base)

Family: the 220 ES5 test262 files whose source contains `with(` / `with (` (`.tmp/with-candidates.txt` in the
worktree). Base: `origin/main` `da995e6f` (2026-12-18), `prepared-census.mts --harness real`: 70 pass, 125
compile_error, 17 fail, 8 skip (`.tmp/base-with.jsonl`; same as `/home/user/js2/.tmp/es5/main.jsonl` but for one
row that timed out there).

## Implementation Plan

- **Module** `src/ir/lowering/object-environment.ts` (new): object Environment Records (§9.1.1.2). A record is the
  `with` statement, its binding object (ToObject via `PREPARED_WITH_OBJECT`), the scope at its entry and the outer
  record. Each reference form a name takes in the body is lowered once there: GetIdentifierReference (HasProperty of
  each record innermost-first, `emitPreparedHasProperty`), GetValue, PutValue (sloppy [[Set]]), a call with
  WithBaseObject as `this`, `new`, `typeof`, `delete`, compound assignment and update, and a body `var`
  (hoisted past the records; its initializer is a PutValue through them). Past the records a name resolves in the
  entry scope, or on the global object where the resolver places it (`withFallbackIsGlobalProperty`).
  Closures created in the body rebuild the records from captured binding objects (`closureRecords`).
  from-ast keeps only the context field, two hooks and the host adapter (its own lowerings, reused).
- **Reuse:** `lowerCarrierCompound` takes a `CarrierReference` (read/write) so members, mapped-parameter cells and
  record references share one compound path; `lowerReceiverCall` (function-object-lowering) is the existing native
  closure call with an explicit receiver; delete uses the resolver's `dynamicDeleteSymbol`.
- **Removed duplicate:** `preparedWithWrites` / `emitPreparedWithWrites` and the with-var-initializer plumbing in
  `var-declaration-lists.ts`, which the general mechanism subsumes.
- **Names in `with` bodies:** `withBodyReferenceSymbol` (checker `resolveName`) is the one fallback the binding
  analyses use where `getSymbolAtLocation` answers nothing (binding writes, write index, module bindings, script var
  homes, implicit globals, function hoisting, function declaration values — a callee under `with` reads the
  function's value, since the Reference decides `this`).
- **Refusals (at lowering, before any claim):** function declarations, methods, classes, generators and async
  functions in the body; names Array.prototype[@@unscopables] lists; var patterns; a write to an SSA local.
- **Acceptance.** Correctness: `tests/issue-8135-prepared-with-object-environment.test.ts` (Node agreement, writes
  through module globals, implicit globals, hoisted vars, function slots, mapped parameters, closure cells, nested
  records); family census with no pass → not-pass; ES5 and ES2015 guards with no reproducible pass → not-pass.
  Code quality: one module owns every reference form; no per-form copy in from-ast; the narrow write slice removed.

## Result

Census (`prepared-census.mts --harness real`), base `origin/main` `da995e6f` vs this branch, 2026-12-18:

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (220 files above) | 70 | 135 | 0 |
| ES5 guard (`/home/user/js2/.tmp/es5/es5-guard1500.txt`, base `main.jsonl`) | 1,257 | 1,270 | 0 |
| ES2015 guard (`es2015-guard600.txt`, base `es2015-base600.jsonl`) | 327 | 328 | 0 |

The box was loaded (load ~18) and two guard runs overlapped: 49 guard rows first came out `timeout` / `child
exited`; rerun alone (`--jobs 1 --timeout-s 300`) all 49 pass. A 6-file TypedArray sample run side by side on base and
branch showed the same noise on both.

Test: `tests/issue-8135-prepared-with-object-environment.test.ts` (2 cases, Node agreement).

Remaining in the family (out of scope here): `parseInt`/`eval` read as values on the Prepared path (≈20 files of
`S12.10_A1.*`), unreachable code after `return` in a nested function (≈5), direct `eval` (other lane), `Function(…)`,
`%GlobalObject%` identity, and V8-divergent PutValue after `delete` (spec behaviour kept: the reference is resolved
before the right-hand side runs).
