---
id: 8891
title: "IR: a number that is always an integer is computed as an i32"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: numbers
es_edition: multi
goal: performance
related: [7683, 8011, 8382, 8667, 8851, 8886, 8888]
depends_on: [8888]
assignee: "ttraenkler/claude-linear-speed"
origin: "Project lead, 2026-12-23: bring js2 on linear memory to V8's speed on the six js2 programs of the wasm.fyi benchmark"
loc-budget-allow:
  # 2026-12-24 (#8891): +14. `lowerElementKey` is the first half of `lowerElementIndex`, split where a number buffer
  # needs the key alone. It reads the lowering context like its neighbours, so it cannot move without them.
  - src/ir/from-ast.ts
---

# #8891 — Integers as i32

## Problem

`((h >>> 7) | (h << 25)) + w` is three integer operations. The IR computed the operands of a bitwise operator as i32, but
kept every sum, every variable and every global between two of them as an f64: an f64 addition, a conversion to an i32 that
wraps, and one back. In SHA-256 that was most of the time.

Three passes narrowed one shape each: `narrowCounters` a loop counter by the shape of its loop, `narrowBitwiseResults` the
result of a bitwise operator, `forwardInt32Words` a quotient under `| 0`. Each had its own proof and its own rewriting.

## Implementation Plan

One analysis and one pass take their place, for both backends.

| Step | Where |
|---|---|
| which integers a value can be, for all values of a function, by a fixpoint from below | `analysis/value-ranges.ts` (was: on demand, giving up at a cycle) |
| the same for one operator, and where values join | `analysis/operator-ranges.ts`, `analysis/range-join.ts` |
| which integers a global or a number buffer can hold, from every store in the program | `analysis/program-ranges.ts` |
| which numbers are computed as a word, i.e. modulo 2^32 | `analysis/word-values.ts` |
| the rewriting | `passes/narrow-integers.ts` |
| an `if` whose condition the ranges decide is the arm it takes | `passes/decided-branches.ts` |
| functions with several blocks | `slotSsaOf` joins the states of the branches forward |
| an array index is tested by one comparison, without the arm for an index past int32 that a buffer does not need | `number-buffer-lowering.ts` |

A sum, a difference or a product has the low 32 bits of the same operation on its operands' low 32 bits, as long as f64
holds it exactly. So `a + b + c` under `| 0` needs no int32 in between, only safe integers. A user that needs the number
itself gets it back from the word if its range is an int32 or a uint32.

**Removed:** `analysis/induction.ts`, `passes/narrow-counters.ts`, `passes/narrow-bitwise-results.ts`,
`passes/forward-int32-words.ts`, and two copies of "the blocks a terminator goes to" (now `successorsOf`).

**Acceptance:** the loops of `INTEGER_LOOPS` in `tests/issue-8891-integer-words.test.ts` have no f64; random programs and
the tests of the replaced passes answer what the JS engine answers on both backends; Acorn is not larger and does not
compile slower.

## Result

Time against V8 for the same source (2026-12-24, Node 22.24.0, a shared 4-core cloud machine where two runs of one binary
differ by up to 40 %, `wasm-opt -O4`, before is the head of #8888):

| Program | Before | After |
|---|---|---|
| sha256-merkle | 7.0x | 1.3x |
| lz77-codec | 7.3x | 4.0x |
| btree-index | 3.2x to 3.8x | 2.9x to 3.5x |
| raytracer, nbody-sim, expr-eval | 0.6x, 1.0x, 28x to 38x | the same, within the noise |

**Size** (`wasm-opt -O4`, linear memory): sha256-merkle 7,484 to 4,732 bytes, btree-index 87,439 to 83,828, lz77-codec
122,355 to 120,124, the others the same. Acorn, unoptimised: 2,569,837 to 2,565,507 bytes on linear memory, 1,862,054 to
1,859,841 on WasmGC. Compiling it takes as long as before (26.5 s and 26.1 s; 24.2 s and 23.9 s, one run each).

**Random programs.** 120 programs of 14 functions each, with typed arrays, globals, loops at the edges of int32 and uint32
and 9 pairs of arguments, ran on both backends and in Node. 116 answered the same after every call. The other 4 stop at a
refusal that the compiler has without this change too (`typed-array-numeric-key-of-more-than-15-digits`).

**Not done.** Parameters and results of functions have no range. A global that only holds int32 is still stored as an f64
and converted. In `lz77-codec`, two positions grow by at most a few bytes per pass of a bounded loop, which these ranges
do not see.

## Tests

- `tests/issue-8891-integer-words.test.ts`: the IR of seven loops, what a global can hold, a decided branch, and 28
  programs at -0, NaN, fractions, 2^31, 2^32 and 2^53 on both backends.
- `tests/issue-7683.test.ts`, `tests/issue-8011-prepared-integer-consumers.test.ts`,
  `tests/issue-8851-int32-words.test.ts` tested the replaced passes and now test this one. Some loops they expected to
  stay f64 are integers now: a counter that ends as a uint32, a second step in one pass. The case for the JS-host target
  is gone from #8011's file, since that target no longer compiles (#8110).
- `tests/issue-3760-counter-range.test.ts`: a step of 2^30 up to a length is now an i32.
