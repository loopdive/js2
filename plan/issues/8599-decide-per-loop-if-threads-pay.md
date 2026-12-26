---
id: 8599
title: "Decide per number loop whether threads pay: proof and cost estimate"
status: in-progress
sprint: Backlog
created: 2026-12-22
updated: 2026-12-26
priority: medium
horizon: l
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
goal: performance
related: [8379, 8394, 8495, 8510]
origin: "Project lead, 2026-12-22: start threads at program start if the compiler finds code that profits, and decide by estimated costs and by how often the code runs"
# 2026-12-26: the public option `shareLoops` and its place in the source input, five lines and two, belong in no other file.
loc-budget-allow:
  - src/index.ts
  - src/ir/prepared-program/program-source.ts
---

# Decide per number loop whether threads pay: proof and cost estimate

## Problem

Threads on shared linear memory make number loops 2 to 3.5 times as fast (#8510), but only loops with enough work. A
loop that is too short gets slower: waking a sleeping helper costs more than the loop. Somebody has to decide per loop,
and the program must not lose anything where threads do not pay.

This is a pool of real threads, started once at the start of the program. Green threads would not help: they take turns
on one core, so a calculation gets no faster.

The program stays single-threaded for JavaScript and does not see the pool. `SharedArrayBuffer` and `Atomics` are #1354.

## Numbers to start from

From #8510, measured with a pool that already runs, on a machine with a load of 55 to 101. All limits are rough.

| Helpers | Handing over a loop | Work per loop that pays |
| --- | --- | --- |
| awake (they wait actively and keep a core busy) | at most 0.4 µs | from about 1 µs |
| asleep | 5 to 9 µs | from about 0.2 ms, clearly from 2 ms |

Two cases are still to be measured there: sleeping helpers with several small blocks per thread, and runs of short loops
with gaps of 5, 20 and 100 µs.

## Plan

### 1. Proof: which loops may be divided

A question of its own next to `src/ir/analysis/loop-dependence.ts` (PR 8461, extended for #8394). The proof of #8394 is
about neighbouring iterations and is not enough:

- accesses outside the inner loop count as harmless there because the copies run in the old order;
- distances are computed modulo 2^32;
- it covers one outer loop around one inner loop, and a matrix product should divide the third loop, outside of both;
- `i * n + j` with an unknown `n`, and a bound that is a parameter, have no form yet;
- two arrays count as different only when both allocations are visible. Otherwise a check in front of the loop has to
  compare their byte ranges and take the ordinary loop when they overlap.

A sum over the iterations is not divided: another order of the additions gives other bits (#7668).

### 2. Estimate when compiling: which loops get a divided version

- Work of one iteration, from the IR operations of the body. Inner loops count with their iterations.
- How often the loop runs: the estimate of 10 per loop depth, passed on over calls, that `src/codegen/ir-inline.ts` uses
  for inlining (`callGraphAndHotness`). It works on finished Wasm functions, so the rule has to move to where both can
  use it.
- A loop whose iterations are known and whose work is below the lower limit gets no divided version.
- A program without a divided loop has no pool, no shared memory and not one byte more.

### 3. Check at run time: divide this time or not

At the loop's entry the iterations are known. `iterations * work of one iteration` is compared with a limit:

- the lower limit while helpers are awake, which one word in shared memory says;
- the higher limit while they sleep;
- no helpers, because the host has none: always the ordinary loop.

Below the limit the ordinary loop runs and nobody is woken. This is ADR-0023 B: static proof, check at the entry, general
path.

### 4. How long helpers stay awake

After a loop the helpers wait actively for a short bounded time, so a run of short loops pays for waking once. That time
keeps cores busy and costs the rest of the program, so it belongs in the estimate: only where the loop sits in another
loop, or the next divided loop is near.

## Who does what

| Part | Owner |
| --- | --- |
| Proof, estimate, check at the entry (this issue) | session "Abhängigkeitsanalyse in IR" |
| Pool, handing out iterations, waiting for the end, contract with the host (#8510) | session "Linear memory backend für IR" |

## Order

After #8394 (its proof is the base) and after number loops run on `f64x2` on linear memory (#8495). One thread still
loses more elsewhere: #8510 names array benchmarks that are 46 to 490 times slower than V8.

## Hosts

Project lead, 2026-12-22: "Threads erstmal in Node testen. Oder auch in Wasm-Time, je nachdem." So Node comes first and
Wasmtime may follow. No other host gets a pool for now, and there the program runs as today.

Wasm cannot start a thread itself, so the host starts the pool. A browser would also need cross-origin isolation for
shared memory, and its main thread may not sleep while it waits.

## Acceptance

- Every result has the same bits as with one thread, with 1, 2, 4 and 8 threads.
- No program of the benchmarks gets slower than with the pool switched off, measured on a quiet machine, beyond the noise
  of the measurement.
- A matrix product with 200 rows is at least 1.5 times as fast with two threads.
- A program without a divided loop is identical byte for byte.

## Implementation Plan (2026-12-26)

One proof, several uses: the regions a loop touches are found once, a check in front of the loop asks what is not known
when compiling, and behind the check the loop may run in lanes, on threads or both.

| Part | Module |
| --- | --- |
| Regions of memory or arrays as sums of products, `i * n + j` with an unknown `n` | `src/ir/analysis/product-sums.ts`, `touched-regions.ts` |
| May the passes run in any order | `src/ir/analysis/independent-passes.ts` |
| Check at the entry: whole numbers, inside the arrays, no overlap | `src/ir/passes/entry-check.ts` |
| Behind the check: i32 indexes, no bounds tests | `src/ir/passes/word-indexes.ts` |
| May the passes run in lanes, and the loops that do | `src/ir/analysis/side-by-side-passes.ts`, `src/ir/passes/widen-passes.ts` |
| Part and launch functions | `src/ir/passes/loop-functions.ts` |
| Which loops, and the call in their place | `src/ir/passes/share-loops.ts` |
| Host functions and shared memory of the module | `src/runtime/platform/shared-loops.ts`, `host-functions.ts` |

It is an option (`shareLoops`), for linear memory without WASI and not for libraries. The host starts the threads and
calls the exported part once per thread. JavaScript and C use the same passes; only the place differs (`vec`, number
buffer or memory).

Quality: the forms of an index stay in `affine-index.ts`, both kinds of arrays and raw memory share one `Region`, and the
two users of host functions (WASI and this) share one module.

Acceptance: same bits as the ordinary program for generated programs; a program without the option is the same byte for
byte.

## Review (2026-12-26)

A reviewer with fresh context found five programs with wrong results and one that did not compile, all only with
`shareLoops`; each has a test now: the counter used as a number in lanes, an array store in the head of the outer loop
(two), `Infinity * 0` in an index, a counter that starts at -0, and a step beyond an i32. Also taken over: loops with few
passes known when compiling stay whole, the lanes have one table and one walk with `widen-loops.ts`, the decision about
lanes is in `analysis/`, the functions of a loop are made in a file of their own, and the limit 2^30 exists once.
Not taken over: one table for the operators on words and on numbers, since each table maps to something else.

## Result (2026-12-26)

Best time in ms on the cloud box (4 cores, Node), option `shareLoops`, linear memory. "Before" is js2 without the option.
Every result is the same number V8 gives.

| Program           | Before | 1 thread | 2 threads | 4 threads |   V8 |
| ----------------- | -----: | -------: | --------: | --------: | ---: |
| matrix 200        |   34.2 |      2.1 |       1.7 |       1.3 | 10.2 |
| stencil 400       |  160.6 |     10.4 |       6.2 |       4.1 | 36.7 |
| n-body 1500       |    7.4 |      3.3 |       1.7 |       1.0 |  6.5 |
| axpy 1M, 20 times |   26.2 |     12.9 |       7.0 |       4.8 | 28.5 |
| mandelbrot 400    |   21.7 |     21.6 |      11.2 |       6.1 | 22.5 |

- 324 random functions against V8, 256 of them divided: no difference.
- Without the option the modules of the comparison programs keep their bytes, on WasmGC and linear memory, except
  n-body: a store by a number key no longer makes `Math.sqrt` replaceable (linear 155 -> 26 KB, WasmGC 106 -> 16 KB).
- `tests/issue-8832-math-write-of-another-key.test.ts` expected `Math.sinh` to have no exact direct form; it has one
  since #8996, on main too. The row says so now.
- 14 cases of four `tests/issue-7106-*` files fail here and on the base alike.
- Left: sums over all passes stay on one thread, SIMD covers f64 only, nested loops get lanes only with the option.
  test262 was not run for this branch. Before a PR: merge main once #8495 and the C frontend have landed.
