---
id: 9566
title: "Run the passes of long loops on several threads, on linear memory"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: l
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
es_edition: multi
goal: ir-full-coverage
depends_on: [8495]
related: [8510, 8394, 9445]
origin: "Project lead, 2026-12-25: automatic threads for long loops"
loc-budget-allow:
  # 2026-12-25: a documented public option with its pass-through, a custom section of the output, and a cache key.
  - src/index.ts
  - src/compiler.ts
  - src/package-linker.ts
---

# #9566 — Threads for long loops

## Problem

#8510 measured that several threads on a shared linear memory pay for number loops, and that awake helpers pay for short
ones too. Nobody writes such code by hand in JavaScript, and an engine does not do it: it has no time for the proof.

## Implementation Plan

An option, `CompileOptions.threads` (`--threads`), because a program with a divided loop needs a shared memory, which its
host has to allow. Without the option the output stays byte for byte what it was.

| Step | Where | Reuses |
|---|---|---|
| Which passes are independent | `src/ir/analysis/divisible-loop.ts`, over polynomials (`integer-polynomial.ts`), ranges (`loop-range.ts`) and slots (`loop-slots.ts`) | `counted-loop.ts` now stands on `loop-range.ts`; `loop-dependence.ts` shares `loop-slots.ts` |
| Which functions a pass may call | `src/ir/analysis/number-functions.ts` | `effects.ts`, `reentry.ts` |
| The question to the running program, the call beside the old loop | `src/ir/passes/divide-loops.ts` | `RenamedCopy` of `iteration-groups.ts` |
| A function that runs some passes | `src/ir/passes/loop-passes-function.ts` | the derived units of monomorphization (`derived-units.ts`) |
| Who runs which passes | `src/backend/linear/shared-job.ts` | |
| The module of a helper | `src/backend/linear/divided-loops.ts` | |
| Lending threads | `src/threads.ts`, the entry `@loopdive/js2/threads` | |

- A loop is divided if each pass only computes, reads arrays and stores elements that no other pass reads or stores. What
  depends on numbers that only the running program knows (`y * w + x`) becomes a test in front of the loop. Sums stay in
  order, so a loop with a sum over its passes stays on one thread.
- The program's own thread opens a loop, runs passes like the others and never waits for a helper that has not taken any.
  A program without helpers runs as before.
- A helper has a module of its own, in a custom section, with the functions it needs. So the program needs no import.

### Acceptance

- The results of JavaScript, bit for bit, with and without helpers.
- Same bytes with the option off.
- Loops too short to gain stay on one thread; measured on real programs.
- Code quality: each module has one concern, no second copy of a proof or of the loop rewriting.

## State, 2026-12-25

Works from the option to threads in Node; paused by the project lead's request to open no new pull requests for now.

Measured 2026-12-25, Node 22.24, four cores of a Xeon at 2.1 GHz, `wasm-opt -O3`, on this branch (without #9445, which
makes one thread alone faster). A loop over `n` elements with `k` rounds of integer work each, time per loop:

| n | k | alone | with 3 helpers | times as fast, two runs |
|--:|--:|--:|--:|--:|
| 256 | 32 | 7.0 µs | 4.5 µs | 1.6 to 2.3 |
| 1024 | 8 | 6.1 µs | 4.5 µs | 1.4 to 2.5 |
| 1024 | 32 | 28 µs | 10 µs | 2.7 to 3.7 |
| 4096 | 32 | 110 µs | 34 µs | 3.2 to 3.7 |
| 4096 | 128 | 581 µs | 159 µs | 3.6 |

Loops of 1 to 2 µs are not divided; their times differ by up to 40 % from run to run on this machine.

Of 22 test programs picked because their loops looked parallel, 11 get a divided loop. Median of the whole program, in
turns with the same program without the option: 2.3, 2.2, 2.1, 2.0, 1.6 and 1.3 times as fast with 3 helpers for six of
them, the same for four, and 0.85 for one.

- **That one is also slower alone** (24.9 to 28.8 ms), and so is another one (11.8 to 15.0 ms), which wins with helpers.
  The loop is the same Wasm in a function of its own, but V8 makes slower code of it. The cause is not known. To be
  measured again on #9445, where most of these divisions are integer ones.
- **Helpers have to return to JavaScript.** V8 replaces the first, slow code of a Wasm function only when it is called
  again. With a helper that never returned, a loop of 0.1 ms got 1.7 times as fast instead of 3.6.
- **Shares have a least size**, because short loops lost time: one program took twice as long with helpers. A share is
  at least 20,000 simple instructions now, and a loop at least 40,000.
- **Helpers sleep when there is no work**, and wake for one long loop or for several shorter ones in a row.

Checked with random programs:

- 3,600 functions, their passes run one by one in reverse order: 521 ran a divided loop, no wrong answer.
- 1,200 other functions, each called 20 times with 2 helpers: 2,725 of the 24,000 calls ran a divided loop, no wrong
  answer.

### Left to do

1. Merge main once #9445 and #8495 are on it, and measure again.
2. The tests of the passes this touches: issues 8394, 8495, 8069, 8102, 8084, 8032, 8094, 8838, 8839, 7354, 3518, 9027.
3. The bytes with the option off, compared with main.
4. An independent review, and its verdict in the pull request.

### Not covered

- Sums of whole numbers, also into the elements of an array (`count[key]++`). They need a sum per thread, and a proof that
  nothing is rounded.
- Loops that start below zero, and loops that call functions which store.
- A program that runs out of stack in the middle of a divided loop and goes on would leave that loop open.
