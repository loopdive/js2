---
id: 7683
title: "IR: SSA view over slots, and counter narrowing decided on the IR instead of on syntax"
status: done
completed: 2026-12-03
sprint: current
created: 2026-12-02
updated: 2026-12-03
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 7682
depends_on: []
assignee: "ttraenkler/claude-perf"
---

# #7683 — SSA view over slots, and counter narrowing on the IR

First work package of
[ADR-0023](../../docs/adr/0023-loop-carried-ssa-and-guarded-speculation.md),
child 1 of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).

## Problem

Loop-carried state lives in mutable slots (`slot.read` / `slot.write`), so no
IR analysis can ask what values a loop variable takes. The proof that a counter
fits `i32` therefore matches TypeScript syntax (`detectI32LoopVar` in
`src/ir/analysis/loop-shape.ts`, consumed by `planI32Slots` in
`src/ir/analysis/i32-slots.ts`) and misses equivalent spellings.

## Measurement

Main `45c5c0b7`, 2026-12-02, Node 22.23.5, 4 cores, Prepared standalone WasmGC
path, mean of 200 runs after 50 warm-up runs, iterative `mixed/fibonacci`
(`benchmarks/suites/mixed.ts`). The rows differ only in the loop increments.

| Loop increment | Counter storage in the emitted Wasm | Time per run |
| --- | --- | --- |
| `i++` | `i32` | 0.166 ms |
| `i = i + 1` | `f64` | 0.255 ms |
| JavaScript in V8 | | 0.19 to 0.20 ms |

Expected effect on Acorn: none measurable by itself. This package is the
foundation the unboxing and speculation children of #7682 ask.

## Implementation Plan

### Target structure

| Module | Concern | New or changed |
| --- | --- | --- |
| `src/ir/analysis/slot-ssa.ts` | For each `slot.read`, its reaching definition: one `slot.write`, the function-entry default, a merge at a loop header or after a branch, or `unknown`. Pure. | new |
| `src/ir/analysis/induction.ts` | From the SSA view: which `f64` slots always hold an int32, and the role of each of their writes (initial constant or step). Pure. | new |
| `src/ir/passes/narrow-counters.ts` | Retypes a proven slot to `i32` and rewrites its reads (`slot.read` + `f64.convert_i32_s`), its writes (`i32.const`, `i32.add`) and its compares against an int32 constant. | new |
| `src/ir/analysis/effects.ts` | `stateSlotsOf`: the slots an instruction keeps its own state in (`forof.*`, the `try` payload, the `switch` discriminant). `effectsOf` now reports all of them as written; before, it omitted the `try` and `switch` ones. | changed |
| `src/ir/program-middleend-ir.ts` | Run the pass after the first hygiene round, before inlining, and repeat hygiene on a function it changed. | one call |

The pass runs on the Prepared path only (`optimizePreparedIrProgramIr`). The
ordinary pipeline, which also serves the JS environment, does not call it.

Reused, not duplicated:

- `effectsOf` gives the slots a loop or an unmodelled instruction writes, and
  says when a function touches slots it does not name (`allSlots`); the view
  has no slot scan of its own.
- `stateSlotsOf` is the one list of instruction-owned slots, asked by
  `effectsOf` and by the counter proof.
- `forEachInstrDeep` and `mapNestedBuffers` (the ADR-0018 traversal).
- The read and write shapes `from-ast.ts` already emits for an `i32` slot, so
  the lowerer needs no change.

Removed duplicate: none in this PR. The syntax matcher stays until the next
package retires it. The two do not agree everywhere, and the difference is a
defect of the matcher (see "Finding" below), so an agreement test is not part
of this PR.

### What is proven

One invariant per slot: "the slot always holds an integer in int32 range". It
is checked write by write; a slot with any other write is left as it is.

1. **Initial write.** Stores an integer constant in int32 range, not `-0`.
   Several are allowed.
2. **Step write.** Stores `read + c` or `read - c` (the read on the left), `c`
   a non-zero int32 constant whose signed value also fits. The read's
   reaching definition is the header merge of a loop, and the write sits in
   that loop's body or update. Several are allowed, each proven by itself.
3. **Bound.** That loop is not a post-test loop, and its condition compares
   the same header merge (either operand order) with a finite constant such
   that the bounded value plus `c` stays in int32 range, or, for `c = 1`
   under `<`, with a `vec.len` or `string.len`.
4. **Exactness.** A slot written inside `forof.*`, `try` or `switch`, or one
   an instruction keeps its own state in, reads as `unknown` and is refused.
   So is every slot of a function with several blocks, a suspension plan, or
   an instruction that touches slots it does not name.

Not narrowed, by design of this package: `i <= n` with `n` unproven (left to
guarded speculation), a counter stepped inside `try` or `switch`, and
`i = 1 + i` (constant on the left).

### Acceptance criteria

- A counter with a constant bound is stored as `i32` when written
  `i = i + 1`, and the benchmark's outer loop shows it in time (same command,
  before and after).
- Unit tests for the view (straight line, branch join, loop header, nested
  loops, `break`, `continue`, labeled block, return, unmodelled kind answers
  unknown), for the proof (each obligation has a refusing case) and for the
  pass (runtime result equals JavaScript for increasing, decreasing, `<=`,
  step 2, both ends of int32, a length bound).
- No verdict change on a loop-heavy test262 subset run on the IR path before
  and after; output of the ordinary pipeline for the JS environment is
  byte-identical.
- Code quality: three new modules, one concern each, none over 300 lines, no
  function over the budget, no budget grant; none of them reads the
  TypeScript syntax tree.
- Adversarial review by a fresh-context agent recorded in the PR body.

## Finding: the syntax matcher is unsound for an unbounded limit

`detectI32LoopVar` stores the counter of `for (let i = 2; i <= n; i++)` as
`i32` although `n` is an `f64` parameter. The emitted loop compares
`f64.convert_i32_s(i) <= n` and steps with `i32.add`, so for `n >= 2^31` the
counter wraps to a negative number and the loop never ends, where JavaScript
ends after `n` iterations. Seen in the emitted Wasm of `mixed/fibonacci` on
main `45c5c0b7`. The IR proof refuses this loop (obligation 3). The retirement
package removes the matcher; the guarded-speculation package gives this loop
its `i32` version back behind a check of `n`.

## Result

Measured 2026-12-02 on the branch (main `45c5c0b7` plus this change), Node
22.23.5, 4 cores.

- **test262, IR path, standalone**: 1369 loop-heavy tests, same command before
  and after (`TEST262_COMPILER_PATH=ir npx tsx scripts/run-test262-paths.mts
  <paths> --standalone`; "before" swaps `program-middleend-ir.ts` and
  `effects.ts` back to main). Both runs: 1269 pass, 87 fail, 13 compile error,
  and the outputs are identical line for line.
- **Ordinary pipeline**: 8 programs (loops with `try`, `switch`, `for…of`, and
  the benchmark suites) compiled for the JS environment and for standalone
  give the same binary hash before and after.
- **Benchmark** (`mixed/fibonacci` written `i = i + 1`, Prepared standalone,
  mean of 200 runs): 0.255 ms before, 0.212 ms after. The outer loop's counter
  is `i32`; the inner `i <= n` loop is refused, as the plan says.
- **Direct `eval`**: a loop variable that `eval` code can write is not kept in
  a slot on the Prepared path, so the proof never sees it.

Follow-ups, not in this PR: one shared `definitionsOf` for the passes that
each build their own value-definition map; a verifier rule that a slot access
has the slot's type (asserted in the test for now); retiring the syntax
matcher.
