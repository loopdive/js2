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
# Not on main yet, and needed first: 8369, 8382, 8537 (their PRs). PR 8486 is on main; without it this is unsafe.
related: [3760, 8369, 8379, 8382, 8537]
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
| `src/backend/linear/object-lowering.ts` | Leaves out the comparison and the trap. |
| `src/wasm/physical/neutral-to-gc.ts` | Unchanged: it drops the claim, so WasmGC modules stay byte for byte the same. |

### Every place that makes a `vec.get` or `vec.set`

What matters for memory is the size of the data, not `length`: the data never shrinks, and is only replaced by a larger one. So
a claim holds as long as the vector and the value of the index are those that were tested.

| Place | Test or proof | Claims |
| --- | --- | --- |
| `from-ast.ts` `elementReader` (`const [a, b] = v`) | none, relies on the trap | no |
| `from-ast.ts` spread of a constant literal | static length; the Prepared path refuses these spreads, so linear cannot show it | no |
| `async/async-prepare-ir.ts`, state 2 | `i < length` in the state before | no, nothing to gain |
| `array-element-lowering.ts`, push of a counted loop | the literal has the room of all its pushes | no, #8666 changes this code |
| `from-ast.ts` element write, compound read, both element reads | `isProvenInBoundsIr` (#3760), or `hasElement` of the number vectors | yes |
| `array-element-lowering.ts`, the three guarded reads | `i32.lt_u index, length` directly around the read, or the proof above | yes |
| `vector-merge-sort.ts` | loop limits `low`, `middle`, `high`, at most the length; the copies have the same length | yes |
| `vector-method-lowering.ts` `pop` | length not 0, read at the old length - 1 | yes |
| `vector-method-lowering.ts` `map`, `filter`, `find`, `reduce`, visits | loop below the length; results have the same length; no callback changes the array; `reduce` throws when empty | yes |
| `array-methods/vec-search-join.ts` | loop between 0 and the length | yes |
| `lower-generic.ts` `forof.vec` | counter compared with the length that was read together with the data | yes |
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
- Acorn is byte for byte the same module on both backends: none of its accesses gets a claim.
- All 48 WasmGC modules of `benchmarks/suites` are byte for byte those of before. 20 of the 48 linear ones changed, each smaller
  (sort-i32 1,610 to 1,460 bytes, matrix-multiply 2,250 to 2,055), the others are equal.

### How the claims were checked

`tests/helpers/element-accesses.ts` compiles a program with every test kept, so that a wrong claim traps on linear memory. It
patches the emitter from outside, `src/` has no option for it. `tests/helpers/random-bounds-program.ts` writes the functions.

- 1,200 random functions, 8,099 claims for each target: no wrong answer on WasmGC, on linear with every test kept, and as shipped.
- The same with a step past 2^31, 40 functions: 8 are wrong, 3 of them trap where the tests are kept. Without the tests two more
  functions of the module fail, whose memory was overwritten. With the source changes of PR 8486 all 40 are right.
- 480 more functions in the copy with PR 8486, which adds a copy of the loop with checked bounds, 80 of them with that step:
  none wrong, 4,444 claims for each target.
- The suite keeps 24 of the functions, on each of the three. The large run stays a probe, because it takes too long for one.

### Left for #8666

The push of a counted loop stores without a claim, so linear memory still tests it. The literal has the room, so it can say
`IN_BOUNDS`.
