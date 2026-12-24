---
id: 8665
title: "An element access the IR has proven or tested is not tested again on linear memory"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8369, 8382, 8537, 8666, 8667 (their PRs). PR 8486 is on main; without it this is unsafe.
related: [3760, 8369, 8379, 8382, 8537, 8666, 8667]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: arrays and number loops on linear memory close to V8 or faster"
# 2026-12-23: 11 lines for the claim, declared next to the two instructions that carry it, and 2 lines that put it on them.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/builder.ts
---

# #8665 — An element access the IR has proven or tested is not tested again on linear memory

## Problem

The IR decides whether an index names an element: a loop proves it, or `i < a.length` is tested around the read. On linear
memory every access then compares the index with the length of the sequence once more and traps. WasmGC engines do that by
themselves and cannot be told not to.

Leaving the test out changes what a mistake costs. Where the IR is wrong about an index, the program traps today. Without the
test it reads or overwrites foreign memory and goes on.

## Implementation Plan

### Who says it

`vec.get` and `vec.set` get `inBounds?: true` (`IrVecAccess` in `src/ir/core/nodes.ts`). A site that has a test or a proof passes
`IN_BOUNDS`. Without it the backend keeps its test.

The other direction, one flag for the one read that relies on the trap, is the smaller diff. It is not taken: every other site
would rely on something it does not say, and a new or forgotten site would be unsafe. This way it is only slower.

| Module | Change |
| --- | --- |
| `src/ir/core/nodes.ts`, `src/ir/builder.ts` | The claim, on the node and as the last argument of `emitVecGet` and `emitVecSet`. |
| `src/ir/lower-generic.ts`, `src/ir/backend/emitter.ts` | Hand it to the backend. `forof.vec` claims it itself. |
| `src/ir/backend/neutral-emitter.ts`, `src/wasm/model/neutral-instructions.ts` | `inBounds` on `sequence.get` and `sequence.set`. |
| `src/backend/linear/object-lowering.ts` | Leaves out the comparison and the trap (`#testIndex`), and with them its two locals. A write asks `written` with the address of the element, which lies in the same block as the sequence. |
| `src/wasm/physical/neutral-to-gc.ts` | Unchanged: it drops the claim, so WasmGC modules stay byte for byte the same. |

### Every place that makes a `vec.get` or `vec.set`

What matters for memory is the size of the data: it never shrinks, and is only replaced by a larger one. So a claim holds as long
as the vector and the value of the index are those that were tested.

**The premise.** The tests and proofs compare with `length`, so `length` must never exceed the data. That holds for the number
vectors of the Prepared path, the only vectors on linear memory: a store to `length` makes a realm array. It does not hold in the
ordinary pipeline. There `const a: number[] = [1, 2, 3]; a.length = 100; f(a, 50)` reads outside of the data after a test that
says yes, and traps on WasmGC. It must hold there before that pipeline targets linear memory.

| Place | Test or proof | Claims |
| --- | --- | --- |
| `from-ast.ts` `elementReader` (`const [a, b] = v`) | none, relies on the trap | no |
| `from-ast.ts` spread of a constant literal | static length; the Prepared path refuses these spreads, so linear cannot show it | no |
| `async/async-prepare-ir.ts`, state 2 | `i < length` in the state before | no, nothing to gain |
| `array-element-lowering.ts` `emitPushInRoom` (#8666) | the literal has the room of all pushes of the loop | no, see the follow-up |
| `from-ast.ts` element write, compound read, both element reads | `isProvenInBoundsIr` (#3760), or `hasElement` of the number vectors | yes |
| `array-element-lowering.ts`, the three guarded reads | `i32.lt_u index, length` directly around the read, or the proof above | yes |
| `vector-merge-sort.ts` | loop limits `low`, `middle`, `high`, at most the length; the copies have the same length | yes |
| `vector-method-lowering.ts` `pop` | length not 0, read at the old length - 1 | yes |
| `vector-method-lowering.ts` `map`, `filter`, `find`, `reduce`, visits | loop below the length; results have the same length; no callback changes the array; `reduce` throws when empty | yes |
| `array-methods/vec-search-join.ts` | loop between 0 and the length | yes |
| `lower-generic.ts` `forof.vec` | counter compared with the length that was read together with the data; no program reached it on linear, where the array of a `for-of` is a realm array or refused | yes |
| `passes/inline-small.ts`, `unroll-and-jam.ts`, `async-linear-prepare.ts` | copy instructions whole, inside of their test; unrolled loops test the last copy | keep it |
| runtime helpers (`vector-ranges.ts`, `vector-callables.ts`) | write `sequence.get` themselves | no |

No pass moves a `vec.get` out of the branch it is in, and Binaryen is not told that traps never happen.

### The proof of counted loops is wrong without PR 8486

128 programs written against the two proofs, 2026-12-23. They break in one way: a counter kept as `i32` whose step goes past 2^31
becomes negative, and `i < a.length` still holds. `a` has ten elements, the loop leaves after four rounds:

| Loop | JavaScript | tested | without the test |
| --- | ---: | --- | --- |
| `for (let i = 1; i < a.length; i += 2147483647)`, reads `a[i]` | 21 | trap | 33, reads `a[0]` |
| the same, `a[i] = 100` | 1531 | trap | 2523, overwrites |
| from 9 by 2147483639 or 2147483640, reads or stores | 101, 1451 | trap | outside of memory |

https://github.com/loopdive/js2/pull/8486 gives the right answer for each of them, tried with its source changes merged into
a copy of this branch. It landed on 2026-12-23, after the base of this branch. **This must not land without it**: the last three
tests of `tests/issue-8665-proven-element-access.test.ts` fail until main is merged in.

### Acceptance

- Linear: no comparison where the claim is made, the trap where it is not. WasmGC: byte for byte the same modules.
- At least 1,000 random functions with indices at and beyond the ends, arrays changed in loops and callbacks, and stores into
  `length` agree with JavaScript, with every test kept (so a wrong claim traps) and as shipped.
- No benchmark slower, no more memory.
- Quality: each site says its claim by one name; no option in `src/` for tests.

## Result

2026-12-23, commit base 79d1ad15db, Node 25.9, Apple M5 Max, `.tmp/pair.mjs`: median ms of one `run` in thread CPU time, before and
after in turns, two passes of 41 and 61 rounds, load 55 to 60. Ratio is after / before; both passes are given.

| Benchmark | V8 | linear before | after | ratio | -O3 before | after | ratio |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- |
| matrix-multiply | 0.225 | 0.114 | 0.096 | 0.85, 0.84 | 0.112 | 0.089 | 0.80, 0.80 |
| find | 0.274 | 0.351 | 0.299 | 0.87, 0.85 | 0.314 | 0.265 | 0.86, 0.84 |
| indexOf | 0.964 | 3.30 | 2.92 | 0.89, 0.89 | 3.26 | 2.98 | 0.92, 0.91 |
| map-filter | 0.143 | 0.094 | 0.090 | 0.88, 0.96 | 0.059 | 0.055 | 0.91, 0.93 |
| push-pop | 0.975 | 0.564 | 0.539 | 0.88, 0.96 | 0.254 | 0.238 | 0.96, 0.94 |
| sort-i32 | 0.504 | 0.625 | 0.593 | 0.94, 0.95 | 0.598 | 0.569 | 0.95, 0.95 |
| sieve | 0.977 | 0.977 | 0.918 | 0.96, 0.94 | 0.639 | 0.613 | 0.96, 0.96 |
| reduce | 1.003 | 0.550 | 0.537 | 0.91, 0.98 | 0.202 | 0.204 | 1.00, 1.01 |
| forEach | 0.042 | 0.060 | 0.063 | 0.96, 1.05 | 0.024 | 0.023 | 0.78, 0.96 |
| reverse | 5.60 | 4.69 | 4.68 | 1.00, 1.00 | 4.68 | 4.66 | 1.00, 1.00 |
| slice, same module | 0.014 | 0.022 | 0.021 | 0.97, 0.93 | 0.018 | 0.019 | 1.07, 1.06 |

- `slice` shows the noise: its two modules are equal byte for byte.
- Memory after 100 runs is the same for each of the eleven: 16 MB, 17 MB for push-pop and reduce.
- Acorn got byte for byte the same module on both backends: none of its accesses has a claim.
- All 48 WasmGC modules of `benchmarks/suites` are byte for byte those of before. 20 of the 48 linear ones changed, each smaller
  (sort-i32 1,610 to 1,460 bytes, matrix-multiply 2,250 to 2,055), the others are equal.
- The simpler `#elementBase` after the review takes more from claimed accesses (sort-i32 1,410 bytes, matrix-multiply 1,989) and
  makes each tested write one `local.tee` longer: at most 106 bytes in a module of 117 KB, 18 with -O3. No difference in time or
  memory (`pair.mjs`, all 24 benchmarks in turns, 41 and 121 rounds).

### How the claims were checked

`tests/helpers/element-accesses.ts` compiles a program so that a wrong claim traps on linear memory: each claimed index is
compared with the length of the vector, not only with its data, whose spare room would hide an index one too far. It patches the
builder and the emitter from outside, `src/` has no option for it. `tests/helpers/random-bounds-program.ts` writes the functions.

Runs of 2026-12-23. The first two are with the functions as they were before the review.

- 1,200 functions, 8,099 claims for each target: no wrong answer on WasmGC, on linear with every index tested, and as shipped.
  480 more with the source changes of PR 8486, 80 of them with a step past 2^31: none wrong, 4,444 claims.
- 40 functions with a step past 2^31, without PR 8486: 8 are wrong. Without the tests two more functions of the module fail,
  whose memory was overwritten. With PR 8486 all 40 are right.
- 200 functions since the review, 1,334 claims checked against the length: none wrong. With a loop proof that accepts
  `i <= a.length`, 16 of them trap (15 where the index is only compared with the data, 13 answer wrong as shipped). With
  `hasElement` weaker by one, 7 trap.

The suite keeps 24 functions, on linear with checked claims, on linear as shipped and on WasmGC.

### Merge with main

- `tests/issue-3518-logical-vector-lowering.test.ts:257` must expect two claimed reads: PR 8486 has the loop twice.
- `src/ir/analysis/loop-shape.ts`, `loopBodyMutatesIndexOrArray`: keep both sides, `isStoreTarget` of this branch and
  `hasDynamicScope` of main.
- `lower-generic.ts` is split on main: `vec.get` and `vec.set` are in `src/ir/lowering/vec-instructions.ts`.
- `tests/issue-3760-counter-range.test.ts:202` counted 5 loops instead of 4 in the reviewer's merge, also without this change.

### Review

2026-12-23, a reviewer with fresh context, this branch with PR 8486 merged in: no wrong claim in about 1,100 random programs of its
own (7,500 claims), 190 written against single claims and all 24 benchmark programs. Its findings:

| Finding | Done |
| --- | --- |
| No test noticed a loop proof that accepts `i <= a.length` | The check against the length, three fixed programs, and loops in the random functions that visit elements. Of 200 functions 16 notice that mistake, before none. |
| The premise about `length` was not written down | Above, and at `IrVecAccess`. |
| A claimed read needs no local | A read needs none now, a write one. This made the code simpler: no branch was added, and the test is built only where it is used. `tests/issue-8513-call-memory.test.ts` got the claimed write of a reference, which nothing covered. |
| `for-of` does not reach linear memory | Said in the table. |

### Possible follow-up

The push of a counted loop (`emitPushInRoom`, #8666) stores without a claim, so linear memory still tests it. The literal has the
room for every push of the loop, so it can say `IN_BOUNDS`.
