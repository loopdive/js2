---
id: 9053
title: "IR: loops carry number variables as parameters instead of in slots"
status: done
completed: 2026-12-24
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: refactor
area: ir
goal: performance
parent: 7682
depends_on: [7683]
assignee: "ttraenkler/claude-loop-values"
# 2026-12-24: the definition of a loop parameter belongs beside the two loop nodes that hold it, and the exhaustive switch
# over the instruction kinds needs its row. The scope walk of the verifier learns where a loop defines and reads its lists; the other checks are a
# module of their own.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
  - src/ir/runtime/verify.ts
---

# #9053 — Loops carry number variables as parameters

Step 2 ("Materialization") of decision A in
[ADR-0023](../../docs/adr/0023-loop-carried-ssa-and-guarded-speculation.md),
child of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).
Step 1 is [#7683](./7683-ir-slot-ssa-view-and-counter-narrowing.md).

## Problem

A variable that a loop changes lives in a mutable slot (`slot.read` /
`slot.write`). The SSA view of #7683 answers which write a read sees, but every
pass that moves or merges code still meets the slot: a slot read has an effect,
so an ordinary pass can neither move it out of a loop nor merge it.

## Measurement

Main `ebafc811a`, 2026-12-24: the number and reference slots left at the end of
the middle end in thirteen benchmark programs (six of wasm.fyi, seven classic
ones), by what their reads see.

| programs | slots | writes and loop heads only | also a branch join | rest |
| -------- | ----: | -------------------------: | -----------------: | ---: |
| wasm.fyi |    81 |                         63 |                 18 |    0 |
| classic  |    66 |                         50 |                  7 |    9 |

Loop parameters alone are enough for about four of five slots. A join behind a
branch needs an `if` with several results, which the IR does not have, so those
slots stay.

## Implementation Plan

**Representation.** `while.loop` and `for.loop` get three optional parallel
lists: `params` (a buffer of `loop.param`, so that every walk over definitions
finds them), `inits` (values from in front of the loop) and `nexts` (values at
the end of a pass, read together before any parameter changes). A parameter
keeps its value behind the loop, so a loop needs no results.

**Modules.**

- `src/ir/core/nodes.ts`, `instruction-fields.ts`: the fields, `loop.param` and
  `regionResults`, the one answer to "which operands does an instruction read at
  the end of its own buffers".
- `src/ir/passes/slots-to-values.ts`: the pass. It reuses `slotSsaOf`,
  `renameDirectOperands` and `mapNestedBuffers`. A slot goes as a whole or stays
  as a whole.
- `src/ir/lowering/control-flow-instructions.ts`: the parameters are Wasm
  locals; the next values are pushed together and stored in reverse. A
  `continue` in a loop with parameters goes to the end of the body, as it
  already does in a `for`.
- `src/ir/runtime/loop-parameter-verification.ts`: length and types of the three
  lists; their scope is checked by the walk in `verify.ts`.

**Position.** Last in the middle end: the passes that read slots through the SSA
view (`narrowIntegers`, `unrollAndJam`, loop copies) keep working unchanged.

**Duplicates removed.** `lower-generic.ts` listed the kinds with nested buffers
twice, and `buffer-walks.ts`, `backend-legality.ts` and `runtime-support.ts` once
each. All of them now take the shared walk of ADR-0018.

**Out of scope.** Reference slots, slots behind a branch join, functions with a
suspension plan, and the first pass that uses the parameters (moving code out of
loops), which is the next step.

**Acceptance criteria.**

1. With the pass switched off, the emitted modules are byte-identical to main.
2. Same answers as JavaScript on both backends.
3. No lane gets slower and the benchmark modules do not grow.
4. Quality: one walk over nested buffers, no per-kind list added; the pass is one
   module with one concern.

## Result

Measured 2026-12-24, this branch against main `dca3f0518`, cloud VM with four
cores.

- **Lowering alone.** With the pass switched off, all 805 programs of
  `scripts/prepared-byte-identity.mts` are byte-identical to main.
  With it on, 144 of them change, and the same programs compile.
- **Same answers.** 1,110 random programs of nested loops of every kind (jumps,
  labels, early returns, swaps, arms that always leave) answer what the JS engine
  answers on both backends. In 345 official tests with loops the same 318 pass.
- **Speed.** No difference outside the noise in V8 for the benchmark programs, on
  either backend. V8's optimizing tier already turns locals into values, so the
  gain has to come from the passes that this makes possible.
- **Size.** Nineteen of 20 benchmark modules get 2 to 158 bytes smaller or stay
  the same per backend, one gets 14 bytes larger. Loops inside loops grow, because
  each level copies what it carries: three nested loops over three variables take
  324 instead of 266 bytes, ten over twenty variables 2,952 instead of 1,078.
  wasm-opt removes the copies (198 against 200 and 893 against 895 bytes at
  `-O3`). Giving an inner parameter the local of the outer one needs an
  interference check in the lowering and is left for a later step.

What the review found and this change fixes: constant folding dropped an arm
whose value the code behind the `if` reads (possible where the other arm always
leaves); following copies from slot to slot recursed once per copy; the paths of
nested buffers in `runtime-support.ts` were a list of their own.

`tests/issue-8892-loop-growth.test.ts` found the last one: a long row of
`s = s + x` was a store per step and became one expression, too deep for the
recursive emission. `splitDeepTrees` stores a value every 500 levels.
