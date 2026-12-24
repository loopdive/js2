---
id: 8510
title: "Measure whether threads on shared linear memory pay for number loops"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: loops
es_edition: multi
goal: ir-full-coverage
parent: 8379
related: [8493, 8495, 1354]
origin: "Project lead, 2026-12-22: besides SIMD, try threads on linear memory; coordinate with the session of the dependence analysis"
---

# #8510 — Threads on shared linear memory

## Problem

Several threads can share a linear memory. They cannot share GC objects: no engine ships that. So a loop whose iterations
do not depend on each other could run on several cores on linear memory only. A JIT cannot do it either, because it has
no time for the proof.

Whether it pays is open. Starting the helpers costs time, and most loops are short.

This is not `SharedArrayBuffer` and `Atomics` for the program (#1354). The program stays single-threaded and does not see
the threads.

## Implementation Plan

### 1. Measure by hand, before the compiler learns anything

Hand-written Wasm, wall time on a quiet machine, 1, 2, 4 and 8 threads, with and without `f64x2`:

- matrix product, 16 to 800 rows, the outermost loop divided;
- `b[i] += 0.5 * a[i]`, 1,000 to 2 million elements, where memory is the limit and not arithmetic;
- equal shares, and smaller blocks that a thread takes when it is done with the last one, because the cores of one
  machine differ in speed;
- helpers that still wait actively, and helpers that sleep;
- one thread on shared memory against one thread on ordinary memory: what the flag costs a program without such loops.

Every result is compared bit for bit with that of one thread.

The answer needed: the least work per loop that pays, and whether the outermost loop is enough.

**Result**, 2026-12-22, Apple M5 Max (6 fast and 12 other cores). The machine never got quiet: six runs, five minutes
apart, 18:38 to 19:08, load average 55 to 101 from other work. Each cell is how many times as fast as one thread, median of
the six runs and the best one. The load hits several threads harder than one, so the medians are lower bounds. Rows above
2 ms of work are left out where one thread itself varied by more than 1.5.

| Loop, scalar | One thread | 2 threads, awake | 4 threads, awake | 2 threads, asleep | 4 threads, asleep |
|---|--:|--:|--:|--:|--:|
| matrix 16 | 0.8 µs | 1.50 (1.55) | 1.64 (2.06) | 0.57 (0.82) | 0.53 (0.61) |
| matrix 32 | 6.4 µs | 1.91 (2.06) | 1.99 (3.31) | 0.59 (0.68) | 0.65 (0.73) |
| matrix 48 | 21.6 µs | 1.97 (2.05) | 1.93 (2.81) | 0.81 (0.90) | 0.80 (0.87) |
| matrix 100 | 201 µs | 1.91 (2.05) | 2.27 (3.03) | 0.99 (1.21) | 1.11 (1.17) |
| matrix 200 | 2.0 ms | 1.82 (1.91) | 3.11 (3.78) | 0.69 (1.39) | 1.34 (1.96) |
| `b[i] += 0.5 * a[i]`, 4,096 | 1.7 µs | 1.71 (1.87) | 1.66 (1.68) | 0.52 (0.57) | 0.48 (0.54) |
| 65,536 | 27.7 µs | 1.98 (2.28) | 2.04 (3.90) | 0.85 (1.01) | 0.81 (0.96) |
| 262,144 | 113 µs | 2.04 (2.32) | 2.31 (3.14) | 1.00 (1.09) | 1.01 (1.29) |
| 2,097,152 | 0.93 ms | 2.07 (2.18) | 3.47 (3.83) | 1.10 (1.26) | 1.17 (2.19) |

- Shared memory costs one thread nothing: median 1.00 in every row with a steady time.
- Handing over a loop costs at most 0.4 µs while the helpers wait actively, 5 to 9 µs in the median when they sleep.
- **Least work that pays:** about 1 µs per loop with helpers that are awake, about 0.2 ms with helpers that sleep, and
  a clear gain there only from about 2 ms on.
- With `f64x2` one thread is 1.1 to 1.9 times as fast. Threads multiply that on matrices (3.2 with four threads at 200
  rows) and less on long arrays (2.0 to 2.7), where memory is the limit.
- Smaller blocks beat equal shares from about 0.1 ms on with eight threads (matrix 200: 5.0 against 4.4) and lose below.
- Dividing the outermost loop was enough in every case. All 41 results have the same bits as one thread, in all six runs.

**Recommendation: stop here for now.** Most loops take microseconds, and then only helpers that wait actively pay, which
keeps whole cores busy while the program does something else. Programs with loops of 2 ms and more gain 1.3 to 2 with
helpers that sleep, and need a host that starts them. One thread still loses far more than that elsewhere: the array
benchmarks are 46 to 490 times slower than V8 (#8529). Take this up again when number loops run on `f64x2` (#8495) and a
program with long loops asks for it.

### 2. Decide who starts the threads (not started)

Wasm cannot start one. A standalone module needs a contract with its host, and must run without helpers when the host has
none. In a browser the main thread may not block, and shared memory needs cross-origin isolation. This decision is the
project lead's, with the numbers of step 1.

### 3. Only if step 1 supports it (not started)

| Part | Owner |
|---|---|
| Shared memory, atomic instructions in the emitter, handing out iterations, waiting for the end | this lane |
| The proof which loops may run this way, as a question of its own next to `src/ir/analysis/loop-dependence.ts` | session "Abhängigkeitsanalyse in IR", after PR 8464 has landed |

What that session said about the proof on 2026-12-22 (read at 217a7e29af, not tried):

- The proof of #8394 is for neighbouring iterations. It is not enough to leave the number of copies open: accesses outside
  the inner loop count as harmless because the copies run in the old order, and distances are computed modulo 2^32.
- It covers one outer loop around one inner loop. A matrix product should divide the third loop, outside of both.
- An index such as `i * n + j` with an unknown `n`, and a bound that is a parameter, have no form yet.
- Two arrays count as different only when both allocations are visible. Otherwise a test in front of the loop would
  compare the ranges of their bytes and pick the ordinary loop when they overlap (ADR-0023 B).
- No loop with a proof calls or allocates, so the allocator needs no part per thread at first.

### Acceptance of step 1

- The table of times is in this file, with machine, date and load, and says from which work per loop on threads pay.
- A recommendation: go on or stop.
