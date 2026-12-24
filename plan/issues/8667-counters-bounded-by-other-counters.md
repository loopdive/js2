---
id: 8667
title: "Loop counters whose start, step or bound is another counter are stored as integers"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8382 (PR 8463).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Known limit of issue 8382; project lead, 2026-12-22: sieve on linear memory faster than V8"
---

## Problem

`countersOf` (`src/ir/analysis/induction.ts`) proves that an f64 slot always holds an int32 only when the slot starts at a
constant and moves by a constant, below a constant or a length. The two hot loops of `mixed/sieve` are outside of that:

```js
for (let i = 2; i * i < N; i = i + 1)
  if (isPrime[i]) for (let j = i * i; j < N; j = j + i) isPrime[j] = 0;
```

`i` is bounded through its square, `j` starts at a product and moves by `i`. Both stay f64: each of the 240,000 rounds of the
inner loop adds and compares in f64 and converts the index. An f64 addition takes three cycles before the next round can
start, an i32 addition one.

## Implementation Plan

1. `src/ir/analysis/counter-bounds.ts` and the version of `induction.ts` that uses it come from PR 8486, unchanged and in a
   commit of their own: how far a condition lets a counter go is asked in one place, by the proof on the source and the one on
   the IR.
2. `src/ir/analysis/value-ranges.ts`: the proof answers a **range** instead of asking for a constant. `induction.ts` keeps the
   question which slots are counters. `IntegerRanges.rangeOf`
   gives the integer range of a value from its definition: a constant, a length, a sum, difference or product of two ranges,
   and a read of a slot. A read takes everything that flows to it in the SSA view: a step ends one step behind the last value
   its loop's condition lets through, every other write brings the range of what it stores. A product that may be `-0` (zero
   times a negative number) has no range, since an i32 has no `-0`.
3. Nothing is repeated until no counter is added: `j` asks for the range of `i` when it needs it, and a value that depends on
   itself has none. The step does not change its sign and is not zero. The condition bounds the counter itself or its
   square: `i * i <= L` leaves `i` between `-floor(sqrt(L))` and `floor(sqrt(L))`, whatever its sign and its way, and also
   where the f64 square is rounded. A slot the front end already stores as i32 has a range too, so
   `j = i + 1` below `i++` is covered.
4. `src/ir/analysis/integer-range.ts`: the arithmetic on ranges and the check for an int32 move out of `static-numeric-range.ts`
   (the proof on the source) and serve both.
5. `src/ir/passes/narrow-counters.ts`: an f64 sum, difference or product that always is an int32 gets an i32 twin, and steps,
   comparisons and truncations use it. This replaces the roles of `CounterWrite`.
6. Nothing else learns of this. No second range proof on the source, no new pass.

### Acceptance

- Both counters of `mixed/sieve` are i32 on both backends, and its inner loop has no conversion between i32 and f64.
- Loops at the edges keep f64 or are exact: a bound close to 2^31 with a large step, a step that can be 0 or negative, a start of
  `-0`, a product of a negative and zero, a fraction, `NaN`, a counter written in the body, a `break`, a counter read behind the
  loop, and a counter captured by a closure.
- Random loops against the JavaScript engine on both backends: no difference.
- No benchmark slower on either backend; Acorn 23/23 files and 2/2 API cases.

## Result (2026-12-23)

Both counters of `mixed/sieve` are i32 on both backends. Its inner loop is one comparison, one store with its bounds
check and one addition, without f64 and without a conversion. The same holds for a triangle (`j = i + 1; j < n`), a loop from the end and a bound that shrinks
(`j < n - i - 1`).

Thread CPU time per call in ms, before and after in turns (`.tmp/pair.mjs`, 31 rounds, Node 25.9, 2026-12-23, on a machine with
a load of 64 to 69, so only the ratios are used). Before against before gave 0.99 to 1.01 for the first table.

| Loops over an array that fits the first cache | WasmGC | WasmGC `-O3` | Linear | Linear `-O3` |
| --- | --- | --- | --- | --- |
| Sieve below 2,000 | 0.85 | 0.94 | 0.82 | 0.86 |
| Only the strides (`j = i * i; j < 2000; j = j + i`) | 0.78 | 0.75 | 0.74 | 0.75 |
| Triangle of 300 | 0.80 | 0.81 | 0.75 | 0.76 |

**`mixed/sieve` itself is not measurably faster.** Three runs each:

| `mixed/sieve` | WasmGC | WasmGC `-O3` | Linear | Linear `-O3` |
| --- | --- | --- | --- | --- |
| After / before | 0.96 to 1.01 | 1.01 to 1.07 | 0.96 to 0.98 | 0.85 to 0.95 |
| Before / before (the noise) | 0.90 to 0.98 | 0.94 to 1.08 | 0.97 to 1.00 | 0.93 to 1.03 |
| After / V8 | 1.27 to 1.45 | 0.88 to 1.06 | 1.11 to 1.19 | 0.68 to 0.81 |

Its array takes 800 KB, more than the first cache holds. The likely reason is that the inner loop waits for memory and not for
the addition; that was not measured on its own. Linear memory without `-O3` is still behind V8.

Of the 96 modules of the benchmark suites (24 programs, two backends, with and without `-O3`) only the four of `mixed/sieve`
change; they get 39 to 43 bytes smaller.

### Checks

- `tests/issue-8667-counter-ranges.test.ts`: nine loop shapes without f64, 73 programs at the edges, a start computed in i32, a loop
  behind 1,500 assignments and 16 random functions, on both backends.
- Random loops with other seeds against the JS engine, on both backends: 400 functions with the committed code (seeds 10000 to
  10399) and 800 with earlier states of the proof and the generator, none wrong and none refused. In 400 more, from the first
  generator, one was wrong, and it was wrong before this change too (see "Found on the way").
- Deliberate mistakes in the proof, the pass and the arithmetic on ranges: 18 by the author, each noticed. The review made 43 more
  and found ten that no test noticed though they matter. Its programs are tests now, and with them the ten are noticed, as are
  mistakes in the i32 product, the i32 difference and the comparisons in i32.
- A review with fresh context: 1,237 random functions and 76 programs of its own against V8, and a run of 750 functions in which
  every value is checked against its proven range (over 11,600 values). None left its range, none was wrong because of this
  change.
- That the root of a rounded square is its number: 189 million pairs of an int32 and a limit next to its square, none wrong.
- Acorn: 23/23 files and 2/2 API cases on both backends.
- Compile time of long functions (800 assignments, branches, loops or counters that depend on each other) is the same as before.

### Known limits

A counter stays f64, and is right, in these cases:

- The bound is not known to be an integer or a constant: `j < n` with a parameter `n`.
- The condition is behind the body (`do { } while`), or it holds the step (`while ((j = j + 1) < n)`), or it is joined with `&&`.
- The counter takes two steps one after the other in one round, or the step has the counter on the right (`i = 1 + i`).
- The step may be 0. That would be right as an i32 too, but the loop does not end then.
- A square is bounded from below (`i * i > n`).
- The counter is written in a `try`, a `switch` or a `for-of` inside its loop.

- `p[b + j]` with a `let b` that is written again: a comparison of a value with itself stays in the inner loop without `-O3`.
  Before, a costlier f64 comparison stood there.

The pass for nested loops (#8394) takes more nests now, 89 instead of 75 of the 168 the review tried.

### Found on the way

- In `for (let i = 2147483646; i <= 2147483647; i++)` the counter wraps to -2^31 on both backends, and the loop goes on, before
  and after this change: the matcher on the source (`detectI32LoopVar`) takes `i` for an int32. #3760 describes it, and
  PR 8486, which landed on 2026-12-23, replaces the matcher.
