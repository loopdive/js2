---
id: 8128
title: "Prepared IR path: generator bodies that branch and loop (a state graph for the generator producer), yield as an expression"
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
related: [7850, 8038, 8123, 8124, 8125]
---

# #8128 — generator bodies that branch and loop on the Prepared path

## Problem

On the Prepared whole-program path a generator body is lowered to IR (`gen.start`, `gen.yield`) and the generator
producer (`prepareLinearSuspendingIrFunction` with `GENERATOR_SUSPENSION`, `src/ir/async-linear-prepare.ts`) splits
it into plan states. The producer took one flat block only: a `yield` inside an `if`, a loop, a `switch` or a labelled
block, a slot written in a branch, a top-level `if` with a `return` (which lowers to several blocks) or a `return`
inside a loop refused the generator (`the generator producer cannot represent its body`, its run-time abort). A
`yield` used as an expression (`var x = yield 1`, `f(yield)`) had no lowering (`unsupported expression kind
YieldExpression`), and from-ast refused a `return` nested in a generator's control flow.

Measured on main `da995e6f7` (2026-12-18), on a 300-file subset (`.tmp/subset.txt` in the lane worktree:
`built-ins/GeneratorPrototype`, `language/expressions/yield`, the non-`dstr` files of
`language/{statements,expressions}/generators` and the files of `language/statements/{try,for,while,do-while,switch,
labeled,for-of,for-in}` that use `yield`, seeded `shuf -n 300`), `prepared-census.mts --harness real --jobs 2`:
78 pass, 158 fail, 20 compile errors, 44 skip. The two largest refusal buckets were the producer's (70 rows: 59
declarations, 11 expressions and methods) and `yield` as an expression (16 rows).

## Implementation Plan

The plan contract already has the shapes a control-flow graph needs (`goto`, `branch`, per-state `updates` of frame
carriers), and the native frame's dispatch and adapter already execute them (the async loop plan of #1373b uses
them). The producer only lacked a way to build them from IR.

1. **A state graph of the body** (new module `src/ir/suspending-state-graph.ts`, `buildStateGraph`): one general
   mechanism, no per-shape special cases. The body's blocks (`br`, `br_if`, block arguments) and the structured
   control instructions the frame cannot take whole (`if`, `if.stmt`, `while.loop` incl. do-while, `for.loop`,
   `labeled.block`, `switch`, `br.label`, `early.return`) become states joined by `goto` and `branch`; each
   suspension ends a state whose successor binds the resumed value, as before.
   - A slot has no storage in a plan: the graph tracks the value each slot holds. Where edges with different values
     meet, the joined state gets a phi (a fresh value) that each arriving `goto` writes through its state's
     `updates`. A loop head's phis are fixed before its body (the slots the loop writes, `writtenSlots`), so back edges
     write them as they arrive; a forward join's are computed once all arrivals are known. A join with one arrival
     continues in that state (no extra state). The same mechanism joins block arguments and a value `if`'s result.
   - Only `goto` states carry updates, so a `branch`'s two edges never share one. Updates run in order, so a phi
     that another write of the same edge reads (a swap, `t = p; p = q; q = t`) is first copied to a phi of a state in
     between.
   - A `switch` dispatches through strict-equality tests of its numeric literals (const + `f64.eq`/`i32.eq`, each an
     ordinary instruction), clauses fall through, `break` leaves.
   - An unsupported piece refuses the whole body (`null`), as the linear producer did; the lowering then makes the
     generator its run-time abort (`unframedGeneratorBody`), never the program's build.
2. **The producer** (`async-linear-prepare.ts`) keeps everything that is not control flow: the profiles, the operand
   rewrite, helpers, rematerialized and fused values (`fuseInstructions`, now per walked buffer and keyed by
   instruction, so nested buffers fuse too), liveness, spills and plan assembly. Its per-instruction loop moves into
   `helperEmitter`, the graph's `StateBodyEmitter`. The linear loop, `completion`, `isSuspendCarrier` and the
   per-block fused indices are removed (moved into the graph, not copied). Multi-block bodies and decomposed control
   are taken only under `nativeFrameShapes`, so the async (host-lane) profile is unchanged.
   Under the same flag every constant is now rematerialized in each helper that reads it, as a string constant
   already was, and stays a plan value for the plan's own reads (a yielded `1`): the RegExp support check requires a
   `js.object.create-regexp` call's selector constant in the call's own function, and a helper that received it as a
   parameter crashed the whole build (`regexp literal support: unproved constructor selector`, already on base for
   `function* g() { yield /a/; }`; with `yield` expressions it would have turned `yield/rhs-regexp.js` from a local
   abort into a build failure). A helper now holds the constants it reads instead of taking them as parameters.
3. **The plan verifier** (`analysis/async-plan.ts`): a value the `updates` write is a phi: it needs no other
   definition, and its spill is required even when no suspension keeps it live. New check: a value live into the
   entry state must be a parameter (a phi some path reaches without an update is undefined).
4. **Carrier types at depth** (`program/dynamic-carrier-types.ts`): `inCarrierTypes` re-types nested buffers too,
   so the lowering-time frame check sees the carriers of instructions inside control flow.
5. **`yield` as an expression** (`from-ast.ts`, `lowerExprUnchecked`): `lowerYield` returns its `gen.yield`'s
   result, the dynamic value `next(v)` sends. `yield*` keeps its refusal.
6. **`return` inside a generator's control flow** (`from-ast.ts`, `lowerEarlyReturn`): the generator refusal was a
   mirror of the retired buffer-epilogue lane; generators reach from-ast only on the native frame lane, whose
   producer ends the state in the return completion.

Out of this slice (refused by name as the generator's abort body; next slices): `yield` inside `try`/`catch`/
`finally` (needs handler states in the native frame, which `preflightFramePlan` refuses today, and `return()`/`throw()`
resumption through `finally`), `yield` inside `for-of` (iterator close on abrupt exit), `yield*`. A `yield` inside
`for-in` plans: its key loop lowers to an ordinary `while.loop`, which the graph takes apart like any other loop.

Acceptance criteria:

- Correctness: the subset gains with 0 pass→not-pass; the 1,200-file ES5 guard has 0 pass→not-pass; Node-agreement
  tests in `tests/issue-8128-ir-generator-cfg.test.ts` for every control shape, phis (post-increment, nested loops,
  swap, value `if`), `next(v)` values, `return` in loops/`switch`, and the local refusal of `yield` in `try`.
- Async byte identity: gc/standalone/wasi binaries of async programs identical on base and branch.
- Code quality: control flow in one new module with one join mechanism (slots, block arguments and value-`if`
  results share it); the producer loses its linear loop instead of gaining a second one; no new refusal widens.

## Result

Subset (300 files, `prepared-census.mts --harness real`, base main `da995e6f7` (`--jobs 2`) vs this branch (`--jobs 1`;
8 rows that timed out under a load of ~15 re-run alone), 2026-12-18):

| | pass | fail | compile error | skip | won | lost |
| --- | --- | --- | --- | --- | --- | --- |
| base | 78 | 158 | 20 | 44 | | |
| this branch | 93 | 143 | 20 | 44 | 15 | 0 |

All 15 moves are fail → pass: `yield` as an expression (`language/expressions/yield/*`, `next/return-yield-expr`,
`yield-as-yield-operand`, `rhs-regexp`), a `yield` in a loop (`within-for`) and generators whose body branches
(`forbidden-ext/b1`). No row became a compile error or a crash.

The remaining producer refusals on the subset (70 rows) are all out of this slice: 58 have a `yield` inside a
`try`, 11 a `yield*`, 2 a `yield` inside `for-of`. `yield*` in expression position (3 rows) keeps its refusal.

ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files, `--jobs 1`, 2026-12-18; base `w11/s5-base.jsonl` on
da995e6f7): `cmp.py` reports base pass 987 → branch pass 989, won 2, **lost 0**. Two rows that timed out or
exited under machine load passed when re-run alone.

Async byte identity (`.tmp/async-ident.mts`: 7 async programs × `gc`/`standalone`/`wasi` through `compile`):
identical sha256 on base and branch. The Prepared path has no async evidence: no async script compiles there on base
or branch (`async frames do not support wasmgc:standalone`, or a `Promise<…>` result with no Prepared result contract),
so the 3 Prepared async scripts the first version of this section cited proved nothing. A straight-line generator program (`.tmp/lin.js`)
grows by 8 bytes (81,100 → 81,108: helpers define the constants they read); its run agrees with node on both.
A 200,000-iteration `for` generator with an `if` around its `yield` plus 50,000 three-yield generators run in
~340 ms (unoptimized, standalone; the loop is a run-time abort on base).

Tests: `tests/issue-8128-ir-generator-cfg.test.ts`; updated expectations in the #7850, #7874, #8038, #8123 and #8125
tests (their refusal examples used `if`/loops/`yield` expressions, which now plan; helpers now define their
constants), and a verifier pin in `tests/ir/issue-1373b-async-plan.test.ts` (an update may not target a resume value).

Follow-ups: #8131 (a yield-free loop or branch in a generator body is split into plan states, so each iteration goes
through the frame's dispatch and phi updates; keep it whole) and #8132 (already on main: a function whose result is a
`Generator<…>` throws `has no Prepared result contract` at build, `source-dynamic-contracts.ts`, failing the whole
program).
