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

Measured on main `74f2d64ee` (2026-12-18): every ES2015 test262 file that defines a generator, uses `yield` and
contains a `try` or a `yield*` — 111 files (58 `try`, 53 `yield*`) — with `prepared-census.mts --harness real --jobs 1`:
17 pass, 83 fail, 6 compile errors, 5 skip. 66 of the 83 fails are the producer's refusal.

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
3. **State graph**: a `try` is taken apart like the other control. The graph is split by concern into three modules:
   `suspending-state-graph.ts` (the walk over blocks and control, the public API), `suspending-state-joins.ts` (states,
   slots, phis, joins, loop heads) and `suspending-try-regions.ts` (handlers, `finally` completion records, labels and
   `leave`), each class extending the one below it:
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
   The return entry is made only once a suspension inside its region needs it (never an unreachable state), and is
   protected by the handler around its `finally` (null outside every region), never by the handler of the `yield` that
   needed it. The parent-chain walk (`enclosingHandler`, `core/async-plan.ts`) is shared with the plan's
   `handlerReturnEntry`.
4. **Producer** (`async-linear-prepare.ts`): passes the graph's handlers and per-state handlers into the plan and to
   liveness; a top-level `throw` is decomposed (only under `nativeFrameShapes`, so async plans are unchanged). Under
   `nativeFrameShapes`, a `coerce.to_externref` of a value its helper rematerializes is rematerialized too
   (`rematerializes`), so that a `throw`'s reason or a global key built from a string constant never becomes a helper
   parameter. A `slot.read` between a value and its one reader no longer stops fusing the value into the reader's
   helper (the graph emits nothing for the read), so a `catch` body's `"a" + n + e` holds its string in one helper
   instead of the frame.
5. **Frame** (`runtime/wasmgc/frame/*`, `backend/wasmgc/async/prepared-async-frame-adapter.ts`,
   `ir/program/prepared-async-frame-{layout,operations}.ts`): the adapter and the frame operations read one shared
   analysis of the states a frame enters from a suspend (`frameEntries`, `frameBindsResume`). A frame state carries
   `catchTo` and (resumed states) `returnTo`. With any `catchTo`, the dispatch runs in an outer loop: the tag catch
   routes by the current state to its `catchTo` (the value in field 1, the mode reset to `next`), else completes as
   before; a `throw(e)` delivered at a resume is thrown inside the dispatch so that the same catch routes it. The
   generator prologue routes `return(v)` at a resumed state with `returnTo` there instead of completing. A return entry
   restores what its suspend kept; a catch entry continues the activation that threw, whose locals hold its values.
   Plans without handlers emit exactly as before.

Out of this slice (refused by name, as the generator's abort body): `yield*` (`gen.yieldStar`, next slice: GetIterator,
then a loop of the inner `next`/`throw`/`return` whose suspends yield the inner result object as is — a frame and realm
change, since a generator's `next` now always wraps `(value, done)` — protected by a handler whose return entry calls the
inner `return`), a destructuring `catch` parameter (from-ast, unchanged), and, in a TypeScript generator with no result
type (`function* g(): Generator<number, void>`), a `return;` inside a `try` with `finally` (the completion record has no
value for it). In a script a bare `return;` returns the dynamic `undefined` and runs the `finally` as any `return`.

Found by the review, in this PR: a switch clause that reads a `let`/`const`/`class` of an earlier clause
(`case 0: let s = 5; case 1: use(s);`) must throw a ReferenceError when the dispatch enters the later clause, which
the lowered switch never checked (a wrong answer on main in plain functions too; this PR made more generators reach it).
On the Prepared lane `switchDiscriminant` now refuses such a switch by name (`crossClauseLexicalRead`,
`switch-case-tests.ts`), the function's run-time abort. The ordinary pipeline keeps its output (the JS-host lane stays
byte-identical); a TDZ check for such reads is follow-up work.

Acceptance criteria:

- Correctness: Node-agreement tests in `tests/issue-8137-ir-generator-yield-try.test.ts` for normal completion, a
  body throw caught, `throw(e)` at a suspended `yield` into a `catch` and through a `finally`, `return(v)` running a
  `finally` (with a `yield` in it, an overriding `return`), nested `finally` blocks, `break`/`continue` past two, a
  rethrow to an outer `catch`, pinned slots written in a loop; plan-shape and verifier pins.
- The subset gains with 0 pass→not-pass and no row turns from a run-time fail into a compile error; the 1,200-file ES5
  guard has 0 pass→not-pass.
- Code quality: the graph's modules each hold one concern and stay under the size budgets; handlers live in the state
  graph next to the other control (one `Join` for the completion record, the
  loop-head phis for pins, one `leave` for `return`/`break`/`continue`); the frame gains one routing mechanism shared by
  throw delivery and body throws; the switch's test emission now goes through the graph's `constant`/`equals` helpers
  instead of a copy; the graph's `thrown` bookkeeping is removed.

## Result

Tests: `tests/issue-8137-ir-generator-yield-try.test.ts` (9 tests: 3 plan-shape, 5 Node-agreement, 1 refusal pin for the
cross-clause lexical read); updated refusal pins in
`tests/issue-{7850-generator-producer,7874-prepared-generator-admission,8123-ir-dstr-generators,8125-ir-generator-control-flow,8128-ir-generator-cfg}.test.ts`.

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

ES5 guard (the 1,200-file ES5 sample, `--jobs 1`, run on this branch before the review fixes, which change no ES5
code path): against the census of main `da995e6f7` `common 1200 base pass 987 new pass 989 won 2 lost 0`; against
the census of main `74f2d64ee` (this branch's base) `base pass 989 new pass 989 won 0 lost 0`.

After the review fixes (`--jobs 2`, 2026-12-18, against main `74f2d64ee`): the 111-file subset 17 → 54 pass, 0 lost
(identical to the branch before the fixes); the 204 generator files of the 1,200-file ES2015 sample 116 → 130 pass,
0 lost; the 40 ES2015 files with a `switch` and a lexical declaration 8 → 8 pass, 0 lost.

Byte identity: async plans (7 TS programs × gc/standalone/wasi and 3 prepared scripts) compile byte-identical base vs
branch. Generators without a `throw` and without a `try` emit as before, except where a `slot.read` sits between a value
the frame cannot hold and its one reader, which now fuses (a generator that was the abort body now runs); a generator
with a top-level `throw` changes bytes on purpose (its state now ends in the reject of the value, which the frame
throws, instead of a helper call that throws).

Size and speed (standalone, unoptimized, min of 3 runs, through the Prepared entry, base main `74f2d64ee` vs this
branch, 2026-12-18, box shared with other lanes): a generator `for..of` loop (200k iterations) 65,129 → 65,129 bytes,
97 → 94 ms; a `switch`/`while` generator 60,221 → 60,221 bytes, 14.3 → 12.9 ms (noise); a `try`/`finally` generator in a
loop (100k yields) aborts on base and runs in 30 ms on the branch (61,301 bytes). Cost inside a `try`: each write of a
pinned slot ends its state in a `goto` (one more dispatch round per write). A 3M-iteration generator loop with a yield
every 1,000 iterations: 43 ms on base and 50 ms on the branch without a `try` (identical bytes: noise), 73 ms with the
loop inside a `try` (the review measured 45.7 → 65 ms for the same pair).

Follow-ups: `yield*` (the next slice, design above); a destructuring `catch` parameter; `return;` in a TS generator
with no result type inside `try`/`finally`; a TDZ check for a switch clause's read of an earlier clause's lexical
binding (refused for now on the Prepared lane).
