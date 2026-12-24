---
id: 8888
title: "IR: a small function takes the place of its call inside loops and branches too"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: functions
es_edition: multi
goal: performance
related: [2856, 3213, 8853, 8886]
depends_on: [8886]
assignee: "ttraenkler/claude-linear-speed"
origin: "Project lead, 2026-12-23: bring js2 on linear memory to V8's speed on the six js2 programs of the wasm.fyi benchmark"
loc-budget-allow:
  # 2026-12-24 (#8888): `flatMapArray` next to its sibling `mapArray`. Two passes had it written out.
  - src/ir/core/nodes.ts
---

# #8888 — Small functions inlined in loops and branches

## Problem

`inlineSmall` left every caller alone that has an instruction with nested buffers: a loop, an `if`, a `try`. So a helper
was inlined only where it hardly matters, and `rotr(x, n)` in SHA-256's round loop stayed a call. The barrier is from
#2856: the pass renamed the result of an inlined call only in the operands of the instructions behind it, not in the
buffers nested in them.

## Implementation Plan

All in `src/ir/passes/inline-small.ts`, which both backends run.

| Step | How |
|---|---|
| walk the caller's buffers at every depth | one recursive `expand(buffer, place)` on the shared `mapNestedBuffers`; the per-block loop and the barrier go |
| rename a result everywhere behind its call | one map for the function (as #3213 already has it for blocks), read after an instruction's own buffers, because a loop's `condValue` and the arm values of an `if` are defined in them |
| splice one call | `inlineCall`, the body of the old loop with its five copies of "keep the call" as one |
| a callee with slots inside a loop | stays a call: its slot is zero at the start of every call, a copy's only once |
| a call in a buffer with a `throw` | stays: the path is rarely taken, and a copy costs its size (see below) |
| a call in an arm of a recursive function, outside its loops | stays: every copy makes the frame larger (see below) |
| limit a callee's operations to 10 | without its constants, which become operands; `rotr` is eight operations and four constants. The limit on the caller's growth counts them |

Shared code instead of copies: the search for a counted string append, which `inlineSmall` and `monomorphize` each had, is
`hasCountedStringAppend` next to the module's other questions about it; `flatMapArray` next to `mapArray` replaces what
`unrollAndJam` and this pass spelled out.

**Acceptance:** `inline-small.ts` is shorter than before; Acorn grows by less than 1 % and recurses as deep; the programs
of `tests/issue-8888-inline-nested-calls.test.ts` answer what the JS engine answers on both backends.

## Result

Time against V8 for the same source (2026-12-24, Node 22.24.0, a shared 4-core cloud machine, `wasm-opt -O4`, before is
the head of #8886):

| Program | Before | After |
|---|---|---|
| sha256-merkle | 24.7x | 6.3x |
| lz77-codec | 10.8x | 7.2x |
| raytracer, nbody-sim, btree-index, expr-eval | 0.6x, 1.8x, 3.1x, 28x | the same, within the noise |

**Size.** `wasm-opt -O4` on linear memory: sha256-merkle 9,776 to 7,484 bytes, btree-index 86,562 to 87,439 (+1.0 %), the
others the same or smaller. Unoptimised, a program that is mostly small helpers grows: sha256-merkle 16,605 to 19,206,
btree-index 147,250 to 150,763.

The first version made Acorn's linear module 15 % larger (2,662,537 to 3,058,963 bytes, unoptimised). 7,735 of its 7,745
copies were of the helpers that put the message of a property access's TypeError together, which #8853 had made shared to
save size. That is why a call next to a `throw` stays. Acorn is then 2,662,715 bytes on linear memory and 1,928,599 on
WasmGC (before: 1,928,421).

**Recursion.** The review found that a recursive function with helpers in its branches overflowed the stack earlier (at
7,167 calls instead of 11,263 in one program on WasmGC, unoptimised), because the copies' values are locals of its frame.
Such calls now stay outside loops, and the depth is the old one.

**Allocation sites.** The merge queue found programs refused with "references retired AllocSiteId": `c2` calls `tof`, and
`main` calls `c2` as an operand of `===`, which is now a place to copy to. The site of a replaced call was retired at
once, so the copy of `c2` that `main` got had a call with a dead site. A chain of plain `return` calls had this before
too. Sites are now retired after the last copy.

**Not done.** A callee with slots stays a call in a loop even if it writes every slot before it reads it, as a `let` with
an initial value does. Telling these apart needs an analysis of its own.

## Tests

- `tests/issue-8888-inline-nested-calls.test.ts`: hand-built callers (condition, update, arm values, a result read in a
  loop, slots, the throwing arm, a recursive function, the size limits), and programs on both backends.
- `tests/issue-2856-inline-small-buffer-caller.test.ts` expected the call to stay; it now expects it to be gone, with the
  same results.
- `tests/ir/inline-small.test.ts`: the two callees that were too large because of their constants now have operations; a chain
  of calls keeps live allocation sites.
- `tests/fixtures/ir-text/closure.js` (#8838): `counter` is copied into the module's initialization, because its constants
  no longer count.
