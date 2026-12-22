---
id: 8394
title: "IR: run four iterations of an outer number loop at once (unroll-and-jam)"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8366
depends_on: [8369, 8382]
related: [8388, 7683]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8394 — unroll-and-jam

## Problem

```js
for (let j = 0; j < N; j++) {
  let sum = 0;
  for (let k = 0; k < N; k++) sum = sum + a[i * N + k] * b[k * N + j];
  c[i * N + j] = sum;
}
```

Each addition waits for the one before it, so the processor computes one product at a time although it could compute
several. A compiler must not reorder the additions of one `sum`: floating-point results would change. The sums of
different `j` are independent of each other, though. Four of them can run side by side in one pass over `k`, and
`a[i * N + k]` is then read once instead of four times. V8 does neither for JavaScript nor for Wasm.

Hand-written Wasm of the loops above and of `c[i] = a[i] * 2.5 + b[i]`, median of 25 samples of thread CPU time on a
loaded machine, 2026-12-22, results bit-identical to JavaScript (`kernels2.mjs`, arrays in locals as the compiler holds
them):

| Matrix, 50 × 50 | times as fast as JS in V8 |
| --- | --- |
| today's code | 1.54 |
| inner loop unrolled four times | 1.61 |
| four columns at once | 2.33 |
| four columns, SIMD from an `f64` array | 2.48 |
| four columns, SIMD from a `v128` array | 3.40 |
| four columns, SIMD, linear memory | 5.87 |

Plain unrolling is not worth its code. Four columns at once are, and they are what SIMD builds on.

## Implementation Plan

One IR pass after `narrowCounters`, which leaves such a nest as `i32` counters, `i32` indexes and unchecked accesses:

| Part | Where | Why there |
| --- | --- | --- |
| An index as `constant + Σ factor · value` | new `src/ir/analysis/affine-index.ts` | a pure question about IR values |
| Counter, step, first and last value of a loop | new `src/ir/analysis/counted-loop.ts` | asked for the outer and for the inner loop |
| Which nest may be jammed: private slots, what varies with the outer counter, dependences | new `src/ir/analysis/loop-dependence.ts` | the proof, without any rewriting |
| The rewrite | new `src/ir/passes/unroll-and-jam.ts` | next to `narrow-counters.ts`, same shape |
| One call | `src/ir/prepared-program/program-middleend-ir.ts` | where the counters are narrowed |

Reused: `definitionsOf` and `slotSsaOf` for the reaching definitions, `renameDirectOperands` and `mapNestedBuffers` for the copies,
the hygiene round for what the copies leave behind.

### When it applies

An outer `for` whose body is `before; inner for; after`, with these facts, each checked on the IR:

1. **Counter.** One slot, `i32`, that starts at a constant, is stepped by a positive constant in the update and written
   nowhere else in the loop. The condition compares it with a constant by `<` or `<=`, or with a vector's length by `<`. A
   group of four fits into the range, and counting one group past the start or the bound does not wrap.
2. **Only known instructions**, from an allow-list: arithmetic, slots, vector reads, in-place vector stores, `if`. No
   call, no `break`, `continue` or `return`. The outer condition and update, which run once for a group, only count, and
   the body uses no value the condition computed.
3. **Every other slot the body writes is private to an iteration**: no read in the body sees a value from the iteration
   before.
4. **What is read after the loop comes from its last iteration.** Only the last copy writes the old slots, so
   `if (a[j] > 0) found = j;` with a later use of `found` keeps the nest as it is.
5. **The inner loop runs equally often in all four iterations**: its condition is computed in the loop and does not vary
   with the outer counter.
6. **No dependence between two of the four iterations.** Two accesses to one array, at least one of them a store, never
   name the same element. The indexes are compared as affine forms modulo 2^32, over all values of the inner counter.
   Arrays are told apart by their allocation. An array that comes from elsewhere may be any other one. Accesses within
   one statement outside the inner loop may meet: their copies run in the old order. That takes four copies of every
   store, also of one that names no counter: `if (flag) c[3] += 1;` adds four times.
7. **It pays**: the inner loop carries a value that varies with the outer counter, in a local or in one array element,
   and the nest is not too large.

### The rewrite

```js
for (; j + 3 < N; j += 4) { // new
  before ×4
  for (k …) body ×4 // what does not vary with j: once
  after ×4
}
for (; j < N; j++) … // the old loop finishes the rest
```

Copies are made instruction by instruction, so a slot all four share has the right value at each of them. The last copy
keeps the original slots: they hold after the loop what they held before the change.

### Acceptance criteria

- `mixed/matrix-multiply` gets faster by about the factor of the hand-written loop (1.5); no other loop benchmark gets
  slower.
- Bit-identical results to JavaScript for: `N` from 0 to 9 (rest iterations), sums of values whose order matters
  (`1e16, 1, -1e16`), a counter and locals read after the loop, `c[…] += …` in the inner loop.
- Left alone: a store another of the four iterations reads (`y[j + k] += …`), an inner bound that depends on the outer
  counter, a sum over both loops, two names that may be one array, calls, `break`.
- A test where each of these conditions alone keeps the nest as it is.
- Code quality: analysis and rewrite apart; no function above the size budget; no new instruction kind; no knowledge of
  a backend.

## Result, 2026-12-22

Median thread CPU time against the branch before this change and against JavaScript in V8 (Node 24, arm64, loaded
machine, runs interleaved, all results identical). The times include filling the arrays.

| Nest | times as fast as before | times as fast as JS |
| --- | --- | --- |
| `mixed/matrix-multiply` (the suite's benchmark) | 1.5 | 1.9 (before: 1.2) |
| product, 50 × 50 | 1.53 | 1.25 |
| product, 50 × 50, `c[…] += …` in the inner loop | 1.98 | 1.31 |
| product, 150 × 150 | 1.69 | 1.37 |
| filter, 3 and 16 taps | 1.46, 1.52 | 1.27, 1.32 |
| count behind an `if` | 1.57 | 1.44 |
| maximum with a branch | 1.40 | 1.30 |
| two sums | 1.30 | 1.09 |
| polynomial in the inner loop | 1.08 | 0.96 |
| matrix times vector (most of the time fills the arrays) | 1.05 | 0.59 |

Of the 28 benchmarks in `benchmarks/suites` only `mixed/matrix-multiply` changes (701 to 1114 bytes); 23 compile to the
same bytes, and the four `dom/*` are refused as before. Acorn compiles to the same bytes: it has no such loop. A jammed
nest costs about 5 ms of compile time.

### The two limits

The first version refused nests of more than 80 instructions. Measured, size is not what decides:

| Inner loop | instructions in the nest | times as fast as before |
| --- | --- | --- |
| 1, 2, 3 sums of products | 45, 55, 65 | 1.45, 1.31, 1.14 |
| 4, 5, 6, 8 sums of products | 75, 85, 95, 115 | 1.06, 0.93, 0.89, 0.80 |
| one sum, a chain of 1, 2, 4, 8, 12 steps | 49, 65, 97, 161, 225 | 1.79, 2.25, 2.79, 2.91, 3.10 |
| one sum of a polynomial of degree 2, 8, 16, 24 | 52, 70, 94, 118 | 1.15, 1.07, 1.07, 1.05 |

Every value the inner loop carries takes a register in each copy. So the limit is three carried values (x86-64 has half
the registers of the machine measured), and 240 instructions only bound the code size.

Two copies gain less everywhere (product 1.28). Eight gain a little more with one sum (product 1.62, filter 1.73 with 16
taps), but lose with four sums (0.91), need eight iterations and a third more code. It stays at four, which is also two
SIMD registers.

### How the proof was attacked

- Random nests from four generators, three of them a reviewer's: on the final state 930 programs with 872 jammed nests, no
  difference to JavaScript. Each generator finds wrong programs when a condition of the proof is switched off.
- Each condition of the proof was switched off on its own. For each one a test fails; for twelve of them only since
  the reviews found that none did.
- One hole was found by reading the proof again, not by the random programs: in `if (a[j] > 0) found = j;` with `found`
  read after the loop, a value an earlier copy stored was lost. This is condition 4 now. The generator had never written
  such a local; it does now and finds the hole when the condition is off.
- A second hole was found the same way: a counter that starts just below 2^31 made the test for a full group wrap, so a
  loop JavaScript never enters ran. The start must be a known constant now (condition 1).
- The review found a third: an inner condition computed in front of the loop (`for (; go; )`). The rewrite looked for it
  in the inner loop, so the program was refused, or an endless loop ended (condition 5). It also found that the form of an
  index looked into a shared value once per use, which doubled the time with each `p = (p + p) | 0`.
- "Every store varies" was taken out for a short time, because no test failed without it. A second review then found
  `if (flag) c[3] += 1;` run once instead of four times: a wrong result no generator had written a program for. The
  condition is back with two tests, and a generator writes such stores now.

### Known limits

- The `ikj` order (`c[i * N + j] += r * b[k * N + j]` innermost): the inner loop waits for nothing, so there is nothing to
  gain without SIMD.
- Two inner loops, a `while` as the inner loop.
- Bounds by `.length` of another array than the one stored into: the store has no static bound, so #8369 makes the array
  one of the realm. The same happens to a stored result of `Math.sqrt`.
- A store in the inner loop to `c[i * N + k]` with `k < N` and a carried sum (sums along a row): the proof also counts
  the counter's value after the inner loop, which is one row further.
- Shapes the compiler refuses before this pass, as before: `Math.max` of a dynamic value, `Math.cos`, two loops in one
  function that declare the same name in some positions.
