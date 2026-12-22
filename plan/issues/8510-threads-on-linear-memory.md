---
id: 8510
title: "Measure whether threads on shared linear memory pay for number loops"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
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

**First numbers**, 2026-12-22, Apple M5 Max (6 fast and 12 other cores), load average 65 to 75 from other work, so the
speed-ups are lower bounds and get replaced by a run on a quiet machine:

- Shared memory costs one thread nothing: 0.99 to 1.00 of the speed.
- Handing over a loop costs 0.1 to 0.2 µs while the helpers wait actively, about 6 µs when they sleep.
- Two threads are 1.9 to 2.0 times as fast from about 8 µs of work per loop on (matrix with 32 rows). Four threads reach
  3.3 to 4.0 on big loops, and little below.
- With sleeping helpers a loop of 30 µs does not get faster (0.9). A loop of 2 ms does (1.3 with two threads, 1.8 with
  four).
- `f64x2` and threads do not add up on big arrays: memory becomes the limit, at 2.4 to 2.6.
- Dividing the outermost loop was enough in every case. All 41 results have the same bits as one thread.

### 2. Decide who starts the threads

Wasm cannot start one. A standalone module needs a contract with its host, and must run without helpers when the host has
none. In a browser the main thread may not block, and shared memory needs cross-origin isolation. This decision is the
project lead's, with the numbers of step 1.

### 3. Only if step 1 supports it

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
