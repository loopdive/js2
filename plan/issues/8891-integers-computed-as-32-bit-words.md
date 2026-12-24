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
| which numbers are computed as a word, i.e. modulo 2^32, and which operations their words decide | `analysis/word-values.ts`, `analysis/word-operations.ts` |
| the rewriting; a comparison with one answer becomes a constant | `passes/narrow-integers.ts` |
| an `if` on a constant is the arm it takes, on the Prepared path | `passes/constant-fold.ts` |
| the f64, int32 and uint32 form of each comparison, in one table instead of two | `shared/contracts/number-comparisons.ts` |
| functions with several blocks | `slotSsaOf` joins the states of the branches forward |
| an array index is tested by one comparison, without the arm for an index past int32 that a buffer does not need | `number-buffer-lowering.ts` |

A sum, a difference or a product has the low 32 bits of the same operation on its operands' low 32 bits, as long as f64
holds it exactly. So `a + b + c` under `| 0` needs no int32 in between, only safe integers. A user that needs the number
itself gets it back from the word if its range is an int32 or a uint32.

The ordinary pipeline keeps an `if` on a constant. Its emitter gives a string that comes out of an `if` the type of the
parameter it is passed to. Without the `if` the string has its own type, which `stack-balance.ts` has to repair, and the
gate on such repairs allows no new one.

**Removed:** `analysis/induction.ts`, `passes/narrow-counters.ts`, `passes/narrow-bitwise-results.ts`,
`passes/forward-int32-words.ts`, two copies of "the blocks a terminator goes to" (now `successorsOf`), and a second table
from f64 comparisons to those of int32 in `dynamic-operator-helpers.ts`.

**Acceptance:** the loops of `INTEGER_LOOPS` in `tests/issue-8891-integer-words.test.ts` have no f64; random programs and
the tests of the replaced passes answer what the JS engine answers on both backends; Acorn is not larger and does not
compile slower.

## Result

Time against V8 for the same source (2026-12-24 04:20Z, Node 22.24.0, a shared 4-core cloud machine where two runs of one
binary differ by up to 40 %, `wasm-opt -O4`; before is the head of #8888, after is this change on main 6c8d06ab0; two
runs):

| Program | Before | After |
|---|---|---|
| sha256-merkle | 5.7x, 5.8x | 1.2x, 0.9x |
| lz77-codec | 7.5x, 7.8x | 6.1x, 4.9x |
| btree-index | 2.3x, 3.2x | 2.0x, 3.4x |
| raytracer, nbody-sim, expr-eval | 0.6x, 1.1x, 31x | 0.5x, 1.0x, 30x |

**Size** (`wasm-opt -O4`, linear memory): sha256-merkle 7,484 to 4,732 bytes, btree-index 87,439 to 83,828, lz77-codec
122,355 to 119,019, expr-eval 77,669 to 77,098, the other two the same. Acorn, unoptimised, against main 6c8d06ab0:
2,569,882 to 2,566,537 bytes on linear memory, 1,862,057 to 1,860,210 on WasmGC. Compiling it takes as long as before
(36.3 s and 33.0 s; 28.8 s and 30.6 s, one run each on a busy machine).

**Random programs.** 120 programs of 14 functions each, with typed arrays, globals, loops at the edges of int32 and uint32
and 9 pairs of arguments, ran on both backends and in Node. 116 answered the same after every call. The other 4 stop at a
refusal that the compiler has without this change too (`typed-array-numeric-key-of-more-than-15-digits`). After the last
merge of main, 44 further programs (10 or 40 functions each) all answered the same.

**Not done.** `(i * -3) | 0` stays an f64 product, since one that may be `-0` has no range. Parameters and results of
functions have no range. A global that only holds int32 is still stored as an f64
and converted. In `lz77-codec`, two positions grow by at most a few bytes per pass of a bounded loop, which these ranges
do not see.

## Tests

- `tests/issue-8891-integer-words.test.ts`: the IR of eleven loops, what a global can hold, a decided branch, and 36
  programs at -0, NaN, fractions, 2^31, 2^32 and 2^53 on both backends.
- `tests/issue-7683.test.ts`, `tests/issue-8011-prepared-integer-consumers.test.ts`,
  `tests/issue-8851-int32-words.test.ts` tested the replaced passes and now test this one. Some loops they expected to
  stay f64 are integers now: a counter that ends as a uint32, a second step in one pass. The case for the JS-host target
  is gone from #8011's file, since that target no longer compiles (#8110).
- `tests/issue-6941-constant-fold-scope.test.ts`: the arm that a constant decides, and the allocations of the other one.
- `tests/issue-8369-number-vectors.test.ts`: one program tested an array that a push may leave empty with
  `Math.max(0, 1) === 0`. That is decided at compile time now, so the push was gone. It tests `Math.random() > 1` instead.
- `tests/issue-3760-counter-range.test.ts`: a step of 2^30 up to a length is now an i32.

## Review (2026-12-24)

An agent with fresh context reviewed the first version and the fixes.

| Finding | Outcome |
|---|---|
| A loop nest in front of a branch no longer compiled: `unroll-and-jam.ts` rewrote one block and dropped the others | Fixed, with a program in the test |
| A counter that its condition lets be zero only became `-0` | Fixed: no bound of a range is `-0` |
| `tests/issue-8394-unroll-and-jam.test.ts` was red | Fixed: a counted loop is recognized with its bound as an i32 |
| A variable with two writers lost its range | Fixed: what has not been reached yet adds nothing |
| 600 branches in a loop took 18 s to compile | Fixed: a round goes through the function in program order, so 11 rounds are enough instead of 1,211; now as fast as main |
| Oversized units, two passes over the same facts, a second table of comparisons, an order in a table that silently mattered, names, stale comments | Split, merged or renamed as proposed |
| Fixes that no test protected | Each of 12 deliberate mistakes in the new code makes a test fail |
| `forEachBodyInstruction` is still written out in other modules of `src/ir/program` | Left for its own issue: this change touches none of them |

A run of all ratchet gates afterwards showed that dropping a decided `if` in the ordinary pipeline adds two repairs to
`stack-balance.ts`. So only the Prepared path does it.
