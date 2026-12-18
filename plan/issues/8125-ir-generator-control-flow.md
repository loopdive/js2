---
id: 8125
title: "Prepared IR path: generator bodies the generator producer and the native frame refused (declarations, string and Boolean frame values, top-level throw)"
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
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [7850, 7874, 7886, 8038, 8123, 8124]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-18 (#8125): +19 lines net on main 694ff8418. Every sync generator (declaration, expression, #8124
  # method) now hands its body to the body unit through the one seam `lowerGeneratorClosureStart` (which also hands
  # the body unit an arguments frame of its own), and `lowerYield` boxes a Boolean through the existing
  # `boxConcreteToDynamic`. Both sit beside their one caller, whose private helpers (`lowerStatementList`,
  # `lowerMutableParameterStorage`) they need; the walk stays in `generator-closures.ts` and the producer changes in
  # `async-linear-prepare.ts`.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-18 (#8125): +7 lines on main 694ff8418. The generator arm of the result type (`irDynamic()`, the body
  # unit's generator object) and the one generator arm of the body, which passes a class method's leading function
  # object or a declaration's module home to the shared seam; the body itself moved into that seam.
---

# #8125 — generator bodies on the Prepared path: declarations, string and Boolean frame values, top-level `throw`

## Problem

On the Prepared whole-program path (standalone WasmGC), a generator body is lowered to IR (`gen.start`, `gen.yield`)
and the generator producer (`prepareLinearSuspendingIrFunction` with `GENERATOR_SUSPENSION`, in
`src/ir/async-linear-prepare.ts`) splits it into states whose instructions run in outlined helpers; the native
generator frame holds the values that cross a state boundary. Four limits refused most generator files:

1. **A generator declaration ran its parameter prologue in the generator unit itself.** A destructured or defaulted
   parameter lowers to a `try`, `if` and slot shapes before `gen.start`, which the producer does not take: the
   declaration refused with `generator-plan producer cannot represent the complete body of g`, a program-wide build
   failure. A generator expression already ran its prologue in an ordinary closure and handed its bound values to a
   body unit (#8123).
2. **A string constant crossing a helper boundary became a plan value**, which the frame cannot hold (`value N
   requires an unsupported scalar/domain mapping`, a build failure).
3. **A Boolean was no frame value** (`{kind:"i32", boolean:true}`), and a yielded Boolean was a native i32 the
   producer refuses.
4. **A top-level `throw`** ended its block `unreachable`, which the producer refused.

Measured on main `3df23ef29` (2026-12-18), on a 300-file subset of the generator directories and the generator
`dstr` files that are not methods (`.tmp/subset.txt` in the lane worktree: 148 files from
`built-ins/GeneratorPrototype`, `language/{expressions,statements}/generators`, 152 from `language/**/dstr` naming a
generator, `prepared-census.mts --harness real`): 72 of 283 comparable rows pass. The refusals, bucketed:
59 producer refusals (mostly declarations whose prologue runs before `gen.start`), about 55 string frame values,
about 14 other scalar/domain gaps, then `yield` as an expression, closure-typed frame values and `yield` inside
control flow.

## Implementation Plan

Mechanisms in order of measured yield (each step measured on the subset before the next):

1. **String constants are rematerialized, not held** (`async-linear-prepare.ts`). Under the generator profile
   (`SuspensionProfile.nativeFrameShapes`, which replaces `suspendFreeIf`; the async profile keeps every shape off,
   so the host lane's plans are unchanged) a `string.const` is no plan value: each helper that reads it runs it
   first (`inlinedPrefix`, in `makeHelper`). Measured alone: 72 → 99.
2. **A generator declaration runs its entry in an ordinary function** (`from-ast.ts`, `generator-closures.ts`). The
   declaration unit becomes a regular function whose result is the generator object; it binds its parameters and
   hands them to the derived body unit through the #8123 seam (`lowerGeneratorClosureStart`, which since #8124 takes
   the body's statements and an optional `self`, so declarations, expressions and methods share it). Reuses the #8123 body unit,
   its frame check (`unframedGeneratorBody`) (so a frame it cannot hold refuses the generator by name as its abort body) and the
   function-object home. Removes the declaration's own `gen.start` arm in `lowerFunctionAstToIr`.
3. **The native frame holds a Boolean** (`prepared-async-frame-layout.ts`). `isNativeFrameValue` = a frame scalar
   or a Boolean-branded i32; `scalar()` keeps the brand so callable signatures still match. The brand is erasable:
   frame conversions happen only at suspend, resume and completion, whose carriers are never Boolean. A yielded
   Boolean is boxed (`boxConcreteToDynamic`) instead of reaching the producer as a native i32.
   `irTypeIsBoolean` moves into `core/types.ts`, where its callers import it, so the clean frame layer can read it
   without a migration-debt edge.
   Steps 1–3 together: 72 → 132.
4. **A top-level `throw` is one ordinary instruction** (`rewriteNativeControl`, beside `rewriteSuspendFreeIf`, which
   now uses it for nested throws instead of its own arm): its helper throws, the dead code after it is lowered
   normally (so runtime-support demands it makes stay), and the block's `unreachable` ends in a new `reject`
   terminator of the thrown value (`completion`). The frame dispatch (`prepared-frame-dispatch.ts`), the adapter
   and the frame operations each gain one `reject` arm next to `resolve`.
5. **A value the frame cannot hold whose one reader follows it** runs in that reader's helper
   (`fusedInstructions`): build legalization inserts such values (`js.value.as_string`) after the lowering-time
   frame check. The pass runs backward, so a chain fuses. What stands between a value and its reader is deferrable:
   a fused instruction, or a pure one (`effectsOf`) whose value the frame holds (the legalization's `is_string`
   test before the `if` that reads it), which keeps its own helper and cannot observe the move. The reader is never
   a `slot.write`, a suspension or a `throw`, whose operand the plan reads itself. The prefix runs in block order.
6. **The build checks the legalized body** (`refuseUnframedGenerator` in `source-dynamic-contracts.ts`, after
   `legalizeOwnDynamicValues`): a generator body whose legalization still leaves a value the frame cannot hold, or a
   shape the producer refuses, is its owner's named refusal (`ownRefusal`), so the abort-body retry makes the
   generator expression or declaration the run-time abort. The lowering-time check and the build's share
   `unframedGeneratorBody` (`async-linear-prepare.ts`).
7. **A rematerialized string constant's later copies are distinct allocations**: the producer forks each later
   copy's site (`forkAllocInInstr`) in the program's registry, which `prepareWholeProgramAsyncFunctions` passes in,
   so a pass that retires one copy's site (a constant property key) leaves the others live.
8. **The body unit reads `arguments.length`**: the entry's arguments count is one more argument of the body unit,
   whose context gets an arguments frame holding it. A frame that reads by index or materializes the object still
   refuses, as "a generator's arguments object".

Out of this slice (refused by name as the generator's abort body; next slices):

- `yield` inside `if`/loops/`try` (needs a CFG producer: branch/goto states, slot carriers through `updates`);
- `yield` as an expression (`var x = yield 1`), mostly with try/finally;
- closure-, boxed- and computed-string-typed values held across a `yield` (string frame slots);
- `"use strict"` bodies: no separate refusal bucket appeared on this subset, so nothing was done for them.

Acceptance criteria:

- Correctness: the subset gains with 0 pass→not-pass; the 1,200-file ES5 guard (`/home/user/lanes/s5.txt`) has 0
  pass→not-pass; Node-agreement tests in `tests/issue-8125-ir-generator-control-flow.test.ts` for each mechanism and
  for the by-name refusals.
- No refusal widens: nothing that was a local abort on base becomes a program-wide build failure.
- Code quality: each mechanism is one function beside its siblings (`rewriteNativeControl` next to
  `rewriteSuspendFreeIf`, `completion`, `inlinedPrefix`, `fusedInstructions`); declarations and expressions share
  one start seam; no host-lane output change (all new shapes behind `nativeFrameShapes`, off for async).

## Result

Subset (300 files, `prepared-census.mts --harness real --jobs 1`, base main `3df23ef29` vs this branch, 2026-12-18):

| | rows compared | pass | won | lost |
| --- | --- | --- | --- | --- |
| base | 283 | 72 | | |
| this branch | 283 | 158 | 86 | 0 |

Status moves on the 283: compile error → pass 48, fail → pass 38, compile error → fail (now a local abort) 21; no
row became a compile error.

After the review fixes and the merge of main `694ff8418` (#8124), the same subset gives the same 158 passes (0 won,
0 lost against the pre-review branch); the four review probes and the property-key probe that were build failures
or crashes now pass.

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, `--jobs 1`, 2026-12-18, on the merged branch, compared with
`cmp.py` against the wave-10 base `w10/s5-base.jsonl` of main `3df23ef29`): 989 pass → 989 pass, 0 won, 0 lost.

Remaining refusals on the subset (non-skip, non-pass, 2026-12-18): run-time traps of other features (19), closure-typed
frame values (17), `yield` as an expression (11), producer refusals of `yield` in control flow (10), then single
rows (boxed frame values, `eval`, `arguments`, mutable captures, class values in functions).

Tests: `tests/issue-8125-ir-generator-control-flow.test.ts`; updated expectations in the #4503, #7850, #7874, #7886,
#8038, #8123 and #8124 tests (the producer now runs on the derived body unit, so its refusal names `g__generator`).

## Adversarial review (2026-12-18)

Verdict: changes requested (1 blocker, 3 major, 4 minor); all fixed, one rename declined.

| Finding | Resolution |
| --- | --- |
| 1 BLOCKER: `yield "a" + x` (and three variants) turned a local abort into a program-wide build failure: the legalization puts an `is_string` test between the string and its reader, which blocked fusing, and the claim check ran before legalization | `fusedInstructions` counts a pure instruction whose value the frame holds as deferrable, so the whole chain runs in its reader's helper; the build checks each legalized generator body (`refuseUnframedGenerator` in `source-dynamic-contracts.ts`, sharing `unframedGeneratorBody`), so a value that survives is the owner's named refusal (abort body). Pinned: the four probes, an uncalled expression, a declaration, and `[x, "q" + x].join()` (refused after legalization, as an abort body) |
| 2 MAJOR: a rematerialized `string.const` kept its allocation site in every copy; a property-key use retired it, and `compile()` crashed | the producer forks each later copy's site (`forkAllocInInstr`) in the program registry, passed by `prepareWholeProgramAsyncFunctions`. Pinned: one site per copy (unit) and the property-key program (Node agreement) |
| 3 MAJOR: `arguments.length` in a generator declaration or its default refused (base passed) | the entry's arguments count is one more argument of the body unit, whose context gets an arguments frame holding it; reads by index or of the object still refuse, as "a generator's arguments object". Pinned: declaration, default, expression; the indexed refusal |
| 4 merge with #8124 (same seam) | merged main after #8124 landed: one `lowerGeneratorClosureStart(statements, self?, functionObject, …)` and one from-ast wrapper serve declarations, expressions and object/class methods; a class method passes its leading function object, a declaration its module home; `tests/issue-8124-ir-generator-methods.test.ts` passes (its refusal now names the first unheld value, `closure`) |
| 5 `irTypeIsBoolean` between `irTypeEquals`' doc and the function | moved above the doc |
| 6 header wrap; rename the export | header rewrapped; the rename is declined: #8124 kept `lowerGeneratorClosureStart`, and the merged seam is that function |
| 7 `: void`; narrating re-export in `boolean-brand.ts` | added; the re-export is gone, callers import from `core/types.ts` |
| 8 `fusedInstructions` took the whole profile, spread arrays (quadratic), undocumented deferral rule | takes the suspension predicate only, pushes reader indices, documents the rule |
