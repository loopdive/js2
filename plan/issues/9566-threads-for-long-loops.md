---
id: 9566
title: "Run the passes of long loops on several threads, on linear memory"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-27
completed: 2026-12-26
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
| Which passes are independent | `src/ir/analysis/divisible-loop.ts`, over indexes as sums of products (`loop-forms.ts`, `integer-polynomial.ts`), ranges (`loop-range.ts`), slots (`loop-slots.ts`) and what stays the same (`loop-constants.ts`) | `counted-loop.ts` now stands on `loop-range.ts`; `loop-dependence.ts` shares `loop-slots.ts` |
| Which functions a pass may call | `src/ir/analysis/number-functions.ts` | `effects.ts`, `reentry.ts` |
| The question to the running program, the call beside the old loop | `src/ir/passes/divide-loops.ts` | `RenamedCopy`, now in `renamed-copy.ts` beside `iteration-groups.ts` |
| A function that runs some passes | `src/ir/passes/loop-passes-function.ts` | the derived units of monomorphization (`derived-units.ts`) |
| What is known in that function: its passes are independent, its arrays are different ones. So it gets the same vector code and unrolling as the old loop | `src/ir/analysis/loop-passes.ts`, asked by `counted-loop.ts` and `element-dependence.ts` | the passes of #8394 and #8495 |
| Who runs which passes | `src/backend/linear/shared-job.ts` | |
| The module of a helper | `src/backend/linear/divided-loops.ts` | |
| Lending threads | `src/threads.ts`, the entry `@loopdive/js2/threads` | |

- A loop is divided if each pass only computes, reads arrays and stores elements that no other pass reads or stores. What
  depends on numbers that only the running program knows (`y * w + x`) becomes a test in front of the loop. Sums stay in
  order, so a loop with a sum over its passes stays on one thread.
- The program's own thread opens a loop, runs passes like the others and never waits for a helper that has not taken any.
  Without helpers it runs the old loop, which stays beside the call.
- A helper has a module of its own, in a custom section, with the functions it needs. So the program needs no import.

### Acceptance

- The results of JavaScript, bit for bit, with and without helpers.
- Same bytes with the option off.
- Loops too short to gain stay on one thread; measured on real programs.
- Code quality: each module has one concern, no second copy of a proof or of the loop rewriting.

## Result

Works from the option to threads in Node. Measured 2026-12-26 on this branch with main 276125764b: Node 25.9, four
virtual cores of a Xeon at 2.3 GHz, `wasm-opt -O3`. A loop over `n` elements with `k` rounds of integer work each, time
per loop:

| n | k | alone | with 3 helpers | times as fast |
|--:|--:|--:|--:|--:|
| 256 | 32 | 4.3 µs | 2.7 µs | 1.6 |
| 1024 | 8 | 3.3 µs | 2.5 µs | 1.3 |
| 1024 | 32 | 17 µs | 8.1 µs | 2.2 |
| 4096 | 32 | 70 µs | 26 µs | 2.6 |
| 4096 | 128 | 459 µs | 148 µs | 3.1 |

Loops with little work for each element gain less: 1.0 to 1.6 for one multiplication, 1.7 to 2.9 for sixteen.

Of 22 test programs picked because their loops looked parallel, 13 get a divided loop. Median of the whole program, in
turns with the same program without the option:

- **Alone, none is slower.** Before the review, two were (24.9 to 28.8 ms and 11.8 to 15.0 ms): the function with the
  passes had lost the vector code and the unrolling of the old loop.
- **With 3 helpers**, seven are 1.1 to 1.7 times as fast, and four the same within 4 %.
- **Two short ones** (1.3 and 1.5 ms) took 15 to 20 % longer in one run. In another run, one of them was 1.3 times as
  fast, and the other was as slow when its helpers were only awake and got no loop. So it is the awake threads that slow
  down the program's own one on this machine, not the division.

What decided the design:

- **Helpers have to return to JavaScript.** V8 replaces the first, slow code of a Wasm function only when it is called
  again. With a helper that never returned, a loop of 0.1 ms got 1.7 times as fast instead of 3.6.
- **Shares have a least size**, because short loops lost time: one program took twice as long with helpers. A share is
  at least 20,000 simple instructions now, and a loop at least 40,000.
- **Helpers sleep when there is no work**, and wake for one long loop or for several shorter ones in a row.

Checked:

- 300 random programs with 3,600 functions, 562 of which ran a divided loop, and 135 with 1,890 loops of the shapes that
  get vector code, which 357 of their functions for helpers have. In a copy of the compiler, the passes run in groups of
  1 to 9, the last group first, and the thresholds are 1, so that short loops are divided too. No wrong answer. With a
  wrong proof planted, 24 of 280 answers are wrong.
- 90 more with 1,080 functions whose loops use module arrays both by their name and as what a function gets (#9472). That
  case had given a wrong answer until the loop asked whether the two are the same array.
- 80 more with 960 functions of whole numbers, whose loops contain quotients and remainders behind a test of the divisor.
  With the mistake that the second review found, answers are wrong.
- In a page of Chromium that is isolated from other origins: a loop of 14.1 ms takes 3.8 ms with 3 helpers. In one that is
  not, no helper starts and the loop takes 14 ms.
- With the option off, the 805 programs of `scripts/prepared-byte-identity.mts` have the bytes of main on WasmGC, every
  third of them on linear memory too, and so have 50 other programs on both.

### Review

A fresh reader found two hangs, one crash of the compiler and the reason for the slower loops. Each has a test now:

- A loop without passes around another one without passes looked long, as the product of two negative numbers is positive.
- A divided loop could run inside another one, because a loop that stores nothing counted as a computation.
- The compiler crashed when a function with a divided loop calls itself.
- No test noticed when helpers ran nothing. One runs the module of a helper on the test's own thread now.
- A host that cannot start a thread left the others waiting for work.

A second fresh reader compared about 7,600 other loops with Node, 8,000 times with real helpers, and found:

- A quotient of whole numbers was computed in front of the loop, where `if (size > 0) n = (w / size) | 0` had not asked
  yet: "divide by zero". Only what cannot fail is computed there now (`speculation.ts`).
- With steps above 100,000,000, the size of a share did not fit into 32 bits, and the loop never ended. Loops whose
  counter takes steps above 65,536 stay on one thread.
- The proof took 2.2 s for a loop with 256 stores, because it worked out each index again for each pair of accesses. It
  takes 0.2 s now.
- Structure: the analysis was one class with three concerns, and `loop-forms.ts` is one of them now; three collectors of
  the instructions of a loop are one; the cost of an instruction is asked in one place; no two functions `divideLoops`.
- The part for web pages had no test. It has one now, with a `Worker` of a page on a thread of Node.

One finding is not followed. `divisible-loop.ts` and `number-functions.ts` both walk through nested code and add up what it
costs. The first one answers a sum of products, from the bounds of the loops it is in, and notes the accesses on the way;
the second one answers a number, for a function without its surroundings. What an instruction costs is shared (`costOf`).

### After the merge: a cheaper test

"answers what the JS engine answers with helpers, again and again" took 18 to 19 s and passed the limit of 35 s on a busy
runner, which sent another pull request (9592) out of the merge queue. One of its 52 programs took 85 % of a round: 32,000
calls of a function with up to 33,000 passes. It makes 100 such calls now, and a round takes 50 ms instead of 338.
The commit before the repair of that fault (`dc1d93efe1`) opens the loop of the function 100 times in the new form, and
not once in the old one, so the test finds the fault better, too. The test takes 3.7 s on a busy machine.

### Not covered

- Telephones: a shared memory has to name its greatest size, here 4 GB, and some may refuse that. Not measured.

- Module variables that hold very long arrays (4,000,000 numbers; 524,288 are divided): they are no number buffers, so
  their length is not known where the loop is, and the stores are not proven to lie inside.
- Calls whose code uses a table or a global of the program, such as `Math.sin`.
- Sums of whole numbers, also into the elements of an array (`count[key]++`). They need a sum per thread, and a proof that
  nothing is rounded.
- Loops that start below zero, and loops that call functions which store.
- A program that runs out of stack in a function that a pass calls, and goes on after that, leaves that loop open. The
  passes themselves cannot run out of it: they are entered once before the loop opens.
- Asking which functions can start again behind the narrowing of integers makes 2 of 50 programs 10 to 17 % smaller, with
  or without threads. That changes other output, so it is left out here.
