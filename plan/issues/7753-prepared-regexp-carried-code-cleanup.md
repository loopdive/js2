---
id: 7753
title: "Prepared RegExp: clean up the code #7722 landed through the #7761 stack (RV-7761 findings)"
status: ready
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, compiler
goal: ir-full-coverage
parent: 7684
depends_on: [7715]
related: [7369, 7689, 7715, 7699]
---

# #7753 — clean up the RegExp code carried by the #7761 stack

PR #7761 (#7715, `RegExp.prototype.exec`) landed #7722's code (realm RegExp literals and `.test`, Codex #7369 R1) with
it. Its release review (RV-7761, comment 7379858251 on PR #7761, head `523e4e66`) approved it and listed seven
non-blocking findings. This issue collects them so they are fixed or explicitly rebutted. No behaviour change is
intended: every item keeps gc and Prepared bytes identical unless noted.

## Findings (from RV-7761)

| # | Kind | Where | Finding |
| --- | --- | --- | --- |
| 1 | quality | `src/ir/program/regexp-literal-support.ts` `constructorSelectors` | Checks that cannot fire: `table.kind !== "compiled"` on a type that is only `"compiled"`; `Array.isArray` on typed readonly arrays; `value.kind !== "i32"` re-tested after narrowing; `as Extract<…>` / `as { value: number }` casts; the `Number.isSafeInteger` / `hasOwn` / truthiness triple. |
| 2 | structure | `src/ir/program-prepare-ir.ts` `realizeRegExpLiteralCalls` | A lowering pass in the prepare driver, not beside its validator in `program/regexp-literal-support.ts`. It repeats the validator's instruction scan, and the two scans disagree: realize walks only `fn.blocks`, the validator also walks `asyncPlan.states`. Latent today (generator and async bodies are refused before this pass); it becomes real once async plans admit literals. |
| 3 | structure | `assertIrRuntimeSupport`, `assertRegExpLiteralSupport` | `phase` defaults to `"source"`, so a caller that omits it silently gets the strict source check. Authentication goes through a module-level `WeakMap` (`verifiedTables`), a hidden side channel between preparation and validation. |
| 4 | nit | `src/backend/wasmgc/resources/native-regexp-literals.ts` `__regexp_create_matcher`; `src/regexp-compiler/literal-table.ts` | A linear `if` chain dispatches the literal selector (O(literals) per creation; a `br_table` would do). The 8192-word chunk limit is checked both in `literal-table.ts` and in the reservation step. |
| 5 | nit | `src/backend/wasmgc/resources/native-source-objects.ts` `nativeSourceObjectLiterals` and `reserveNativeSourceObjectResources` | Both still read `ROWS[feature]` beside the new `rowOf` helper (#7715 merge). |
| 6 | info | `src/runtime/wasmgc/values/regexp-vm-arms.ts`, `regexp-vm-bodies.ts` | `typedLocalJoins` keeps two forms of two VM arms so legacy gc bytes stay identical. Unifying them is a gc-bytes change and needs the owner's decision. |
| 7 | process | `plan/issues/7369-prepared-regexp.md` | #7369 is still `in-progress` with no R1 result recorded, although R1 (#7722) landed through this stack. |

## Implementation Plan

Measure first, on current main once #7761 has landed: `npm run -s check:prepared-bytes` and
`byte-diff-corpus --corpus sample` and `--corpus regexp` as the base for every item below.

1. **`constructorSelectors`** (`regexp-literal-support.ts`): drop the unreachable checks and the casts. Type the table
   rows so the narrowing is the compiler's, not a runtime check. Keep one validation per input fact. No new helper.
2. **One literal-call scan** (`regexp-literal-support.ts`): move `realizeRegExpLiteralCalls` next to the validator and
   give both one iterator over a function's instructions that covers `fn.blocks` and `asyncPlan.states`. The prepare
   driver (`program-prepare-ir.ts`) calls it and keeps no RegExp logic of its own. Add a test that pins the shared
   iterator over an async plan, as a refusal if async literals stay refused.
3. **Explicit phase, no side channel**: make `phase` a required parameter of `assertIrRuntimeSupport` and
   `assertRegExpLiteralSupport` (update every caller). Replace the `verifiedTables` `WeakMap` with a verified-table
   value that preparation returns and validation receives.
4. **Selector dispatch**: emit `br_table` over the literal selector in `__regexp_create_matcher`. Check the chunk limit
   once, in `literal-table.ts`. This changes Prepared bytes for programs with RegExp literals (standalone only); list
   the changed `check:prepared-bytes` rows. gc bytes must stay identical.
5. **`rowOf`**: use `rowOf` at both `ROWS[feature]` sites, `nativeSourceObjectLiterals` and
   `reserveNativeSourceObjectResources`.
6. **`typedLocalJoins`**: no code change here. Ask the owner whether legacy gc may take the typed-join form (a gc byte
   change on every RegExp program). If yes, it is its own issue. Record the decision in this file.
7. **#7369 R1 result**: add the R1 result (what #7722 delivered, landed via #7761) to
   `plan/issues/7369-prepared-regexp.md`, and set its status for what remains (R2+).

**Code-quality acceptance:** no unreachable branch or cast remains in `constructorSelectors`; exactly one
instruction scan for RegExp literal calls; no module-level state between preparation and validation; no file or
function grows past its budget.

**Correctness acceptance:**
- `tests/issue-7369-native-regexp-vm.test.ts`, `issue-7689-prepared-regexp-values.test.ts` and
  `issue-7715-prepared-regexp-exec.test.ts` pass.
- `byte-diff-corpus` sample and regexp corpora are IDENTICAL on default and wasi.
- `check:prepared-bytes` is identical except for the rows item 4 lists.
