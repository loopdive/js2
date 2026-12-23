---
id: 8666
title: "A number vector starts with room for the pushes its loops surely do"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8369 (PR 8461).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Known limit of issue 8382; project lead, 2026-12-22: sieve on linear memory faster than V8"
---

## Problem

`const a = []; for (let i = 0; i < 100000; i = i + 1) a.push(1);` starts with a vector without room. Each push calls the helper
that stores or grows, and the vector grows step by step: it copies its elements about twice, and on linear memory the old
places are never used again.

## Measured before the plan

`mixed/sieve` with its push loop rewritten by hand in the text format, everything else unchanged. 2026-12-23, Node 25.9, Apple
M-series, 41 rounds in turns with V8, median ms of one `run` in thread CPU time, two passes, load about 50:

| Push loop | WasmGC | linear |
| --- | ---: | ---: |
| today | 1.32, 1.39 | 1.10, 0.93 |
| with room | 0.98, 1.05 | 0.97, 0.98 |
| stored inline while there is room, vector without room | 0.92, 1.03 | 0.59, 0.56 |
| with room, stored inline while there is room | 0.59, 0.62 | 0.47, 0.48 |
| with room, stored inline without a test | 0.58, 0.57 | 0.56, 0.54 |
| with room, stored by a small helper the engine puts in place | 0.62, 0.59 | 0.49, 0.46 |
| V8 | 0.88, 0.98 | 1.00, 1.00 |

So both halves are needed, the test for room costs nothing that can be measured, and a small helper does as well as inline code.
The canonical loop (`for (let i = 0; i < 100000; i++) a.push(i)` right behind the literal, `canonicalCountedPushPlanForLiteral`)
has room and no test already. `sieve` misses it because its bound is a name, `matrix-multiply` because its loop fills three arrays.

## Implementation Plan

### Where the capacity can be seen

The length stays the length: no program can tell the room. In the compiler the capacity is read by

- the grow-or-store helper (`vector-grow-store.ts`): it grows when the index is not below the capacity, and fills the gap between
  the length and the index with holes itself, so what lies in the room beforehand does not matter;
- the bounds test of the engine (WasmGC) or of `sequence.get` and `sequence.set` (linear). Every read of an element that is not
  proven to exist tests the length first (`emitSafeVecGet`);
- the new helper of step 3.

`slice`, and with it `map`, `filter` and the scratch vector of `sort`, allocates by the length, so no room is ever copied.

### Steps

1. **The count.** `surePushes` in `src/ir/arrays/array-length-proof.ts`, next to `leastLengthBefore` and on the same
   `leastPushes`: the pushes of the statements behind the allocation. It stops at the first statement that may leave the block
   (`return`, `throw`, `break`, `continue`), call something that may throw (any call but a `push`) or read a property of what may
   be missing: what is behind it is not sure.
2. **The room.** `vectorElements` (`number-vector-elements.ts`) bounds the count, `SourceNumberVectors.roomOf` answers it for a
   literal that is a number vector, and `lowerArrayLiteral` hands it to the capacity `vec.new_fixed` already has. The ordinary
   pipeline has no number vectors and keeps the capacity of its canonical plan.
3. **The store.** A new helper `append.f64` (`vector-callables.ts`, its body next to the others of #8537 in
   `vector-ranges.ts`): it stores the number and counts it if there is room, and answers whether there was. `push` gets its entry in
   `vector-method-lowering.ts` like every other method: `append`, and only if that answers no, the grow-or-store helper. The push
   of a canonical loop whose count fits the room keeps its store without a test (`emitPushInRoom`, shared with the ordinary
   pipeline), so that these modules need neither helper. No new IR instruction, no new emitter method, the same code on both
   backends.
4. **The limit** is the one a store past the end already has (2^20 elements, 8 MB, about 2 ms; now `MAX_ELEMENTS_AHEAD`): both are
   memory for elements the program has not stored yet. Only an operator that throws (`"p" in 5`) can end the loop early after
   step 1. Such a loop to 10^8 would reserve 800 MB each time it fails, and linear memory is full after five; with the limit it is
   8 MB.
5. **A bound known at run time** (`i < n`): only if the measurement supports it and the code stays small.

### Acceptance

- `mixed/sieve`, `array/push-pop` and the other benchmarks that fill by `push` allocate each vector once.
- `mixed/sieve` on linear memory is faster than V8.
- No benchmark slower or with more memory on either backend; Acorn 23/23 files and 2/2 API cases, its modules byte for byte the same.
- A loop that fails early, many times, does not fill linear memory.
- Quality: one count of pushes for both proofs, one limit, no second mechanism for `push` on a number vector.

## Result

2026-12-23, Node 25.9, Apple M-series, load 65 to 95. Median ms of one `run` in thread CPU time, 15 rounds in turns with V8 and
with the build before (79d1ad15db). `mixed/sieve` is faster than V8 on both backends, raw and with -O3.

| Benchmark | V8 | WasmGC before | WasmGC | linear before | linear |
| --- | ---: | ---: | ---: | ---: | ---: |
| mixed/sieve | 1.084 | 1.416 | 0.754 | 1.240 | 0.635 |
| mixed/sieve -O3 | 1.061 | 0.970 | 0.619 | 0.739 | 0.552 |
| mixed/matrix-multiply | 0.239 | 0.119 | 0.098 | 0.126 | 0.099 |
| mixed/matrix-multiply -O3 | 0.240 | 0.120 | 0.094 | 0.120 | 0.096 |
| array/forEach | 0.051 | 0.069 | 0.029 | 0.081 | 0.026 |
| array/map-filter | 0.127 | 0.112 | 0.068 | 0.116 | 0.072 |
| array/push-pop | 0.968 | 0.982 | 0.504 | 0.935 | 0.367 |
| array/reduce | 0.814 | 0.874 | 0.399 | 0.849 | 0.357 |
| array/find | 0.298 | 0.371 | 0.329 | 0.379 | 0.340 |

- `array/slice`, `sort-i32`, `reverse`, `indexOf`: 0.77 to 1.00 of the time before. With -O3 the modules of all of `array/*` are byte
  for byte those of before; so are those of `string/*`, `mixed/csv-parse`, `fibonacci`, `text-search` and Acorn, raw and with -O3.
- The gain of `array/*` is not the room, which the canonical loop had: its push read the length as an f64 and made an i32 of it.
- Size: a module with a push that may grow gets the `append` helper. `sieve` 706 → 806 bytes on WasmGC (-O3 408 → 456) and
  1638 → 1783 on linear memory (-O3 1001 → 1102), `matrix-multiply` 1114 → 1235 and 2250 → 2404. `array/*` 3 bytes less.
- Linear memory after 2000 runs: 16 to 17 MB in each of these, before and after (`matrix-multiply` 16 → below 1 MB: it no longer
  grows its memory at all).

The phases of `sieve`, 31 rounds, the same table before and after:

| Lane | fill before | fill | strike | count | all before | all |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V8 | 0.880 | 0.847 | 0.131 | 0.162 | 1.151 | 1.140 |
| WasmGC | 1.112 | 0.277 | 0.171 | 0.175 | 1.393 | 0.623 |
| WasmGC -O3 | 0.616 | 0.311 | 0.172 | 0.175 | 0.988 | 0.658 |
| linear | 0.609 | 0.133 | 0.185 | 0.123 | 0.914 | 0.441 |
| linear -O3 | 0.298 | 0.163 | 0.169 | 0.134 | 0.614 | 0.466 |

**What the fill still does.** Handwritten into an array of known size it takes 0.040 ms on linear memory and 0.050 on WasmGC, where
making the array takes another 0.16. Per element the compiled loop reads the length, reads the capacity and compares, tests the
bounds of the store again, stores, and writes the length back. Nearly all that is left is the length, which each round loads after
the round before has stored it. Handwritten on linear memory (41 rounds, two passes, 2026-12-23 06:02): 0.041 ms with the length in a
local that is written once behind the loop, 0.138 with the length in memory, 0.146 with the test of the capacity too. The call costs
nothing, since the engine puts the helper in place. To keep the length in a local needs a proof that nothing in the loop reads it or
throws; that is not part of this.

**The limit** is 2^20 elements (8 MB), as for a store past the end. It covers what the canonical plan reserved before (10^6). A loop to
10^8 that fails in its first round, 20 times in one entry call: with the limit 168 MB of linear memory and the right answer, without it
`unreachable`, since 4 GB are full. The test `#8666 limit` runs this program.

**Fills by size**, ms for 10^6 pushes in all, 41 rounds in turns, 2026-12-23 05:55, load about 100. The bound is a number in the loop
(room, before and now) or a parameter (no room; the store in place is what helps):

| Elements | V8 | WasmGC, known | linear, known | WasmGC, parameter | linear, parameter |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 3.17 | 0.91 → 0.89 | 2.78 → 2.10 | 5.22 → 4.53 | 7.70 → 4.83 |
| 16 | 1.53 | 3.85 → 1.47 | 3.71 → 1.25 | 6.37 → 4.93 | 5.47 → 3.73 |
| 100 | 2.07 | 4.80 → 0.98 | 4.60 → 1.16 | 6.39 → 4.01 | 5.30 → 2.77 |
| 1,000 | 2.76 | 4.82 → 1.15 | 5.09 → 1.78 | 5.31 → 2.33 | 5.40 → 2.28 |
| 100,000 | 6.28 | 6.80 → 2.71 | 5.24 → 1.55 | 8.95 → 5.54 | 6.46 → 2.43 |
| 1,000,000 | 7.56 | 6.05 → 2.38 | 4.89 → 1.71 | 8.07 → 4.43 | 6.21 → 2.10 |
| 4,000,000 | 26.2 | 34.3 → 17.0 | 25.0 → 7.06 | 34.6 → 18.5 | 24.1 → 8.44 |

**A bound known at run time** (`i < n`, `i < b.length`) is not built. Room set by hand in the module of
`function f(n) { const a = []; for (let i = 0; i < n; i++) a.push(i); … }`, which this change has compiled, ms for 10^6 pushes in all,
2026-12-23 03:12, load 100 to 185:

| Elements | WasmGC | with room | linear | with room |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 4.35 | 2.47 | 3.01 | 1.67 |
| 1,000 | 2.42 | 1.58 | 2.17 | 1.28 |
| 10,000 | 5.61 | 1.80 | 2.68 | 1.27 |
| 100,000 | 6.99 | 2.56 | 2.57 | 1.34 |

So it would pay (1.5 to 3 times), but it is no small addition: `vec.new_fixed` takes a constant capacity, so it needs another helper
that takes the room, clamped; and the bound has to be evaluated before the loop, which is only right for a name that is proven to be
a number and not written before the loop (the parameter `n` above is not proven: it is a dynamic value whose `valueOf` runs in every
round).

### What gets no room

Each of these answers as before, and the store in place helps the vector that grows too (the parameter in the table above):

- a bound that is only known at run time;
- pushes behind a condition, in a `while` loop, in a callback, or in a loop with `break` or `continue`;
- pushes behind a call, an explicit `return` or `throw`, or a property read of an unknown value: a call may throw, and the room would
  be for nothing;
- elements that are stored by index in a loop with more than one statement;
- the ordinary pipeline, which has no number vectors.

### Known limits

- A loop to a million that fails by an operator (`"p" in 5`, a symbol in a multiplication) leaves 8 MB behind each time, so linear
  memory (4 GB) is full after about 500 of them in one entry call (400 take 3071 MB). Before, the vector grew with its pushes. A loop
  that fails by a missing property gets no room and is not concerned.
- With -O3 Binaryen puts the grow helper in place too, and `sieve` is about as fast as without -O3.
- Growing fills the new half with holes before it copies. Without that, 100,000 pushes without room take 1.59 instead of 2.57 ms per
  10^6 on linear memory and the same on WasmGC (`grow` writes the gap itself). Not part of this.

### Simpler than before

`push` on a number vector is one entry in the table of its methods, no longer a special case of the lowering all vectors share, and
the store behind the last element is written once (`emitPushInRoom`) for both pipelines.

### Checks

- `tests/issue-8666-vector-room.test.ts`, 83 tests: 20 programs against the JS engine on both backends; the module without the helper that
  grows (its body replaced by `unreachable`) still answers right for each program whose pushes are all counted; the limit; the count.
- 19 deliberate mistakes, one at a time, in the count, the limit, the helper and the lowering: each is noticed by a test. Two were not
  at first (no limit; `break` in the block of the vector), and the tests were completed.
- 960 random functions, 480 with one to three array methods and 480 with nested loops, conditions, `break`, `continue`, `return`,
  exceptions and a second name around the pushes: all answer what V8 does on both backends.
- Acorn 23/23 files and 2/2 API cases on both backends, its modules byte for byte the same (4,134,647 and 2,966,205 bytes).
- Parity corpus, 805 programs: 765 the same, 40 refused as before, none different.
- 35 test files around vectors, and the gates. Two tests fail with and without this change:
  `ir-algorithms-cluster` (console output of `algorithms.ts`) and `issue-4566-standalone-algorithms-module-init` (deferred callable).
