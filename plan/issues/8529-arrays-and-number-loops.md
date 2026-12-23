---
id: 8529
title: "Arrays and number loops: catch up with V8 on both backends"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
complexity: XL
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, so not in `related`: 8369, 8382, 8394 (number vectors), 8396, 8409, 8479 (packed arrays), 8495 (f64x2).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: new focus on arrays and number loops"
---

# #8529 — Arrays and number loops: catch up with V8 on both backends

Parent issue. It holds the profile, the order and the targets; each child has its own plan and PR.

## Targets

- First: every array benchmark takes at most 5 times as long as in V8, on both backends.
- Linear memory: `mixed/matrix-multiply` and `mixed/sieve` faster than V8.
- WasmGC: `mixed/matrix-multiply` at least as fast as V8. For `mixed/sieve`, proposed after the profile: at most as long as V8.
- No other benchmark slower on either backend, no result other than JavaScript's.

## Where the time goes

2026-12-22, Node 25.9.0, Apple silicon, machine under load. Self time in V8's sampling profiler, in percent, modules as
compiled. `matrix-multiply` and `sieve` without the number vectors of #8369. In WasmGC V8 inlines more, so the columns
"search" and "insert" are less sharp there; their sum holds.

| Program | Backend | search in the table | insert, grow | index as string | callbacks | box, compare | memory | rest |
|---|---|---|---|---|---|---|---|---|
| `array/find` | linear | 48 | 1 | 22 | 17 | 5 | 1 | 5 |
| | WasmGC | 38 | 4 | 24 | 16 | 3 | 15 | 1 |
| `array/forEach` | linear | 62 | 20 | 6 | 6 | 0 | 2 | 3 |
| | WasmGC | 27 | 41 | 2 | 3 | 0 | 18 | 9 |
| `array/indexOf` | linear | 72 | 1 | 18 | 0 | 2 | 5 | 1 |
| | WasmGC | 79 | 0 | 8 | 0 | 10 | 0 | 3 |
| `array/map-filter` | linear | 52 | 31 | 6 | 5 | 1 | 1 | 5 |
| | WasmGC | 33 | 48 | 4 | 3 | 1 | 5 | 6 |
| `array/push-pop` | linear | 63 | 24 | 0 | 0 | 1 | 1 | 11 |
| | WasmGC | 26 | 28 | 0 | 0 | 1 | 12 | 32 |
| `array/reduce` | linear | 53 | 26 | 8 | 2 | 0 | 0 | 11 |
| | WasmGC | 48 | 29 | 1 | 6 | 0 | 11 | 5 |
| `array/reverse` | linear | 72 | 6 | 13 | 0 | 0 | 9 | 0 |
| | WasmGC | 70 | 26 | 3 | 0 | 0 | 1 | 0 |
| `array/slice` | linear | 64 | 26 | 3 | 0 | 0 | 2 | 4 |
| | WasmGC | 24 | 40 | 0 | 0 | 0 | 18 | 17 |
| `array/sort-i32` | linear | 75 | 9 | 13 | 1 | 0 | 0 | 2 |
| | WasmGC | 40 | 39 | 12 | 1 | 0 | 5 | 2 |
| `mixed/matrix-multiply` | linear | 58 | 1 | 23 | 0 | 2 | 11 | 6 |
| | WasmGC | 71 | 7 | 15 | 0 | 1 | 5 | 3 |
| `mixed/sieve` | linear | 56 | 23 | 3 | 0 | 0 | 7 | 11 |
| | WasmGC | 24 | 58 | 4 | 0 | 0 | 4 | 10 |

Bytes allocated in one run, counted per type on linear memory:

| Program | MB | index strings | table and its entries | arguments of callbacks |
|---|---|---|---|---|
| `array/push-pop` | 20.2 | 67 % | 33 % | |
| `array/sort-i32` | 34.2 | 95 % | 5 % | |
| `array/map-filter` | 4.8 | 55 % | 29 % | 16 % |
| `array/reduce` | 24.0 | 57 % | 27 % | 16 % |
| `array/indexOf` | 305 | 99.8 % | 0.2 % | |
| `array/slice` | 7.5 | 64 % | 36 % | |
| `array/reverse` | 611 | 99.9 % | 0.1 % | |
| `array/forEach` | 2.2 | 56 % | 27 % | 17 % |
| `array/find` | 50.7 | 61 % | 1 % | 38 % |

**The largest cause is the hash table.** The elements of an array are properties of an object, under the text of their index.
Searching, inserting and growing take 49 to 90 % of the time on linear memory and 42 to 96 % on WasmGC. The assumption that
the strings are the main cause holds for memory, not for time: making them takes 0 to 24 %. Boxing, checks and calls come
behind that.

## What open PRs already give

All of them put together with this stack, thread CPU time against the same function in V8 (raw / after `wasm-opt -O3`):

| Program | WasmGC | linear |
|---|---|---|
| `mixed/matrix-multiply` | 0.5 / 0.5 | 0.5 / 0.5 |
| `mixed/sieve` | 1.3 / 1.0 | 0.9 / 0.7 |
| `array/*` | 56 to 490 / 56 to 517 | 46 to 445 / 42 to 464 |

- https://github.com/loopdive/js2/pull/8461, https://github.com/loopdive/js2/pull/8463 and
  https://github.com/loopdive/js2/pull/8464 lay an array that provably holds only numbers and never leaves its function out as
  a sequence of `f64`. So the targets for `matrix-multiply` and `sieve` are met once they land, on both backends, with three
  small merge conflicts. Any array method but `push` ends the proof, hence nothing for `array/*`.
- https://github.com/loopdive/js2/pull/8425, https://github.com/loopdive/js2/pull/8434 and
  https://github.com/loopdive/js2/pull/8493 keep arrays without a table on WasmGC, as a pass over the finished program, up to
  the number of index strings held ready. Measured on the last one: `array/*` 40 to 437 times as long as V8.

## Order

1. #8536: dense arrays in the shared runtime. Every array gains, also one that leaves its function or holds objects.
2. #8537: array methods on number vectors, with their callbacks put in place. On top of the three PRs above.
3. Checks out of loops and `f64x2` on linear memory (#8495), after those PRs land.
4. `string/split` and `string/substring`, then property reads for Acorn.
5. #8530: objects that never leave their function are not created. #8531: memory given back inside a call. Both start with a
   measurement on the state after 1 and 2.
