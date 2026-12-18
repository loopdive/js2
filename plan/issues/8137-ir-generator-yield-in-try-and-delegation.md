---
id: 8137
title: "Prepared IR path: a yield inside try/catch/finally (handlers in the generator state graph and frame); yield* next"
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
related: [7850, 7851, 8038, 8125, 8128]
---

# #8137 — a `yield` inside `try`/`catch`/`finally` on the Prepared path

## Problem

On the Prepared whole-program path the generator producer (`prepareLinearSuspendingIrFunction` with
`GENERATOR_SUSPENSION`) splits a generator body into the states of a plan (`src/ir/suspending-state-graph.ts`, #8128).
A `try` in a generator body had no plan form: the producer refused the whole generator (`the generator producer cannot
represent its body`, its run-time abort), with or without a `yield` inside the `try`. The plan contract had handlers
(`IrAsyncHandler`) but no producer built them, and the native frame refused them (`preflightFramePlan`, the frame layout
gate and the adapter), so `throw(e)` at a suspended `yield` could only complete the generator and `return(v)` could not
run a `finally`.

Measured on main `74f2d64ee` (2026-12-18): every ES2015 file (`/home/user/lanes/es2015.txt`) that defines a generator,
uses `yield` and contains a `try` or a `yield*` — 111 files (58 `try`, 53 `yield*`), `.tmp/subset.txt` in the lane
worktree — with `prepared-census.mts --harness real --jobs 1`: 17 pass, 83 fail, 6 compile errors, 5 skip. 66 of the 83
fails are the producer's refusal.

## Implementation Plan

One mechanism, inside the existing state graph and frame (no parallel generator path):

1. **Contract** (`core/async-plan.ts`): a state may name the `handler` a throw from its body enters; a handler may have a
   `returnEntry` (generator plans only), the state a `return(v)` delivered inside its region enters; a resume value may
   come from a `returned` edge. `planReturnEntries` and `handlerReturnEntry` answer, for each resumed state, where a
   `return(v)` goes (the innermost handler with a return entry). A generator suspend's `rejected` handler is its resumed
   state's handler.
2. **Plan graph and verifier** (`analysis/async-plan-graph.ts`, `analysis/async-plan.ts`): `stateEdges` adds the edge to
   a state's handler and a suspend's return-entry edge, so liveness keeps what a handler entry reads across suspends. The
   verifier checks the new fields (`invalid-suspend` for a generator suspend whose throw would leave its resumed state's
   handler; `invalid-handler` for a return entry of the wrong source or in an async plan).
3. **State graph** (`suspending-state-graph.ts`, `tryStatement`): a `try` is taken apart like the other control:
   - its block, then its `catch`, each protected by a handler; the `catch` entry binds the thrown value into the
     binding's slot;
   - the slots the `try` writes are pinned at its head (the loop-head mechanism, `loopHead`), and a write of a pinned slot
     inside the region ends its state in a `goto` that updates the phi, so a handler entry sees every point's slots;
   - a `finally` is a `Join` whose carried values are the completion record (code, value); a normal end, `return`,
     `break`/`continue` past it (labels remember how many `finally` blocks they sit in), a throw and a `return(v)` each
     arrive with their own code, and after the body a `branch` chain on the code continues each (a throw is a `reject`,
     which the frame routes to the next handler);
   - a `throw` ends its state in the `reject` of its value (the frame throws it, so a handler catches it), which also
     makes a throwing arm stop at its join; a slot the body reads that some arrival at a join does not hold has, on that
     arrival, its type's default (as an unwritten local), instead of refusing the rest of the body.
   The return entry is made only once a suspension inside its region needs it (never an unreachable state).
4. **Producer** (`async-linear-prepare.ts`): passes the graph's handlers and per-state handlers into the plan and to
   liveness; a top-level `throw` is decomposed (only under `nativeFrameShapes`, so async plans are unchanged). Under
   `nativeFrameShapes`, a `coerce.to_externref` of a value its helper rematerializes is rematerialized too
   (`rematerializes`), so that a `throw`'s reason or a global key built from a string constant never becomes a helper
   parameter.
5. **Frame** (`runtime/wasmgc/frame/*`, `backend/wasmgc/async/prepared-async-frame-adapter.ts`,
   `ir/program/prepared-async-frame-{layout,operations}.ts`): a frame state carries `catchTo` and (resumed states)
   `returnTo`. With any `catchTo`, the dispatch runs in an outer loop: the tag catch routes by the current state to its
   `catchTo` (the value in field 1, the mode reset to `next`), else completes as before; a `throw(e)` delivered at a
   resume is thrown inside the dispatch so that the same catch routes it. The generator prologue routes `return(v)` at a
   resumed state with `returnTo` there instead of completing. A return entry restores what its suspend kept; a catch entry
   continues the activation that threw, whose locals hold its values. Plans without handlers emit exactly as before.

Out of this slice (refused by name, as the generator's abort body): `yield*` (`gen.yieldStar`, next slice: GetIterator,
then a loop of the inner `next`/`throw`/`return` whose suspends yield the inner result object as is — a frame and realm
change, since a generator's `next` now always wraps `(value, done)` — protected by a handler whose return entry calls the
inner `return`), a destructuring `catch` parameter (from-ast, unchanged), and a `return;` without a value inside a
`try` with `finally` (no plan form for the completion value).

Acceptance criteria:

- Correctness: Node-agreement tests in `tests/issue-8137-ir-generator-yield-try.test.ts` for normal completion, a
  body throw caught, `throw(e)` at a suspended `yield` into a `catch` and through a `finally`, `return(v)` running a
  `finally` (with a `yield` in it, an overriding `return`), nested `finally` blocks, `break`/`continue` past two, a
  rethrow to an outer `catch`, pinned slots written in a loop; plan-shape and verifier pins.
- The subset gains with 0 pass→not-pass and no row turns from a run-time fail into a compile error; the 1,200-file ES5
  guard has 0 pass→not-pass.
- Code quality: handlers live in the state graph next to the other control (one `Join` for the completion record, the
  loop-head phis for pins, one `leave` for `return`/`break`/`continue`); the frame gains one routing mechanism shared by
  throw delivery and body throws; the switch's test emission now goes through the graph's `constant`/`equals` helpers
  instead of a copy; the graph's `thrown` bookkeeping is removed.

## Result

Tests: `tests/issue-8137-ir-generator-yield-try.test.ts` (6 tests: 2 plan-shape, 4 Node-agreement); updated refusal
pins in `tests/issue-{7850-generator-producer,7874-prepared-generator-admission,8123-ir-dstr-generators,8125-ir-generator-control-flow,8128-ir-generator-cfg}.test.ts`.

Subset (111 files above, `prepared-census.mts --harness real --jobs 1`, base main `74f2d64ee` vs this branch,
2026-12-18):

| files | base pass / fail / CE / skip | branch pass / fail / CE / skip |
| --- | --- | --- |
| 58 with `try` | 17 / 37 / 4 / 0 | 54 / 0 / 4 / 0 |
| 53 with `yield*` | 0 / 46 / 2 / 5 | 0 / 46 / 2 / 5 |
| all 111 | 17 / 83 / 6 / 5 | 54 / 46 / 6 / 5 |

37 fail → pass, no other transition. The 4 `try` compile errors are a destructuring `catch` parameter (from-ast,
`try/dstr/*`); the `yield*` rows are the producer's refusal (2 of them program-wide on base already, a `yield*` in an
object/class generator method).

ES5 guard (1,200 files, `--jobs 1`): `cmp.py` against the lane's base run: `common 1200 base pass 987 new pass 989 won 2
lost 0`.

Async plans: 7 TS programs × gc/standalone/wasi and 3 prepared scripts compile byte-identical base vs branch.

Size and speed (standalone, unoptimized, min of 3 runs, `.tmp/perf.mts`): a generator `for..of` loop (200k
iterations) 65,129 → 65,129 bytes, 94 → 89 ms; a `switch`/`while` generator 60,221 → 60,221 bytes, 10.8 → 10.3 ms
(noise); a `try`/`finally` generator in a loop (100k yields) aborts on base and runs in 27 ms on the branch (61,331
bytes).

Follow-ups: `yield*` (the next slice, design above); a destructuring `catch` parameter; `return;` without a value
inside `try`/`finally`.
