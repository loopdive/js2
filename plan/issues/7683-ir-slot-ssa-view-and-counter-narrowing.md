---
id: 7683
title: "IR: SSA view over slots, and counter narrowing decided on the IR instead of on syntax"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-02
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
| `src/ir/analysis/slot-ssa.ts` | For each `slot.read`, its reaching definition: one `slot.write` value, a merge at a loop header or `if` join, or the function-entry default. Pure; walks buffers through `forEachNestedBuffer`. | new |
| `src/ir/analysis/induction.ts` | From the SSA view: which slot is a counter of which loop (one initial definition, one step `read ± integer constant`), and its integer range from the loop condition. Pure. | new |
| `src/ir/passes/narrow-counters.ts` | Retypes a proven counter slot from `f64` to `i32` and rewrites its reads (`slot.read` + `f64.convert_i32_s`) and its step write (`i32.add`). | new |
| `src/ir/program-middleend-ir.ts` | Run the pass after the first hygiene round, before inlining, and repeat hygiene on a function it changed. | one call |

The pass runs on the Prepared path only. The ordinary pipeline also serves the
JS environment, whose output must stay byte-identical.

Reused, not duplicated: the ADR-0018 traversal (`forEachNestedBuffer`,
`mapNestedBuffers`), `dominanceOf` for the block level, and the read and write
shapes `from-ast.ts` already emits for an `i32` slot (`readPromotedI32Slot`),
so the lowerer needs no change.

Removed duplicate: none in this PR. The syntax matcher stays until the next
package retires it. The two do not agree everywhere, and the difference is a
defect of the matcher (see "Finding" below), so an agreement test is not part
of this PR.

### Proof obligations for narrowing a slot

All must hold; otherwise the slot is left as it is.

1. Every definition reaching the loop header is either the initial value or
   the step. The initial value is an integer constant in `i32` range and not
   `-0`.
2. The step is the only write inside the loop, executes at most once per
   iteration, and is `read + c` or `read - c` with `c` a non-zero integer
   constant.
3. The loop condition bounds the counter before the step runs: `read < K` or
   `read <= K` (mirrored for a decreasing counter), where `K` is an integer
   constant, a `vec.len` or a `string.len`, such that `K + c` stays in `i32`
   range.
4. The view is exact for the slot: no write in a buffer kind the view does not
   model. An unmodelled kind makes the view answer "unknown", never a guess.

A bound that is an unproven value (`i <= n` with `n` a parameter) fails
obligation 3 and is left to the guarded-speculation package.

### Acceptance criteria

- A counter with a constant bound gets the same storage, step and compare
  whether it is written `i++` or `i = i + 1`, and the benchmark's outer loop
  shows it in time (same command, before and after).
- New unit tests for the view (straight line, `if` join, loop header, nested
  loops, `break` and `continue`, unmodelled kind answers unknown), for the
  counter analysis (each obligation has a refusing case) and for the pass
  (runtime result equals JavaScript for increasing, decreasing, `<=`, step 2,
  bound from `vec.len`).
- No verdict change on a loop-heavy test262 subset run on the IR path before
  and after; the ordinary pipeline is not touched.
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
