---
id: 9904
title: "The full test262 run also measures native programs"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: infrastructure
area: ir
goal: test262-conformance
sprint: current
parent: 9357
related: [9357, 9668, 9811, 9840]
---

# A test262 score for native programs

Project-lead request of 2026-12-27: native compilation as a third target of the same compile, with a test262 score of
its own, and the same in the benchmarks. This issue is the score; the benchmarks get their own.

A native program is the finished module for linear memory, translated to LLVM's text and built by clang (ADR 24). So it
shares everything with linear memory, and a run that measures linear memory only has to build and run it.

## Implementation Plan

Measured 2026-12-27 on branch `claude/library-for-linear-memory` (9ca354781), container with 4 cores, clang 18. Time of
clang for one test262 program:

| | `-O0` | `-O1` | `-O3` |
| --- | --- | --- | --- |
| ordinary test | 0.36 s | 3.2 s | 4.5 s |
| asynchronous test | 0.7 s | 7.3 s | 9.4 s |
| Temporal test | 2 s | 19 s | not measured |

- The run builds with `-O0`. The score then says whether js2 translates the program correctly. It does not test
  LLVM's optimizer, which `js2 --native` uses with `-O3`.
- **`src/native/observed-program.ts`** and **`observed-program-c.ts`** (new): the module of a test has no imports and
  tells its result through exports. A C `main` calls them and writes down how each step ended, what was thrown and what
  was printed. `runObserved` answers with the same exports, so the worker judges both in the same way.
- **`src/native/module-to-llvm.ts`**: C can be told of an exception that leaves the module (`NativeEntries.thrown`).
- **`scripts/compiler-pool.ts`** and the worker: the job for linear memory keeps its program for the native job.
- **`test262-sharded.yml`**: a run that measures linear memory measures native programs too, as
  `test262-ir-native-measurement`. The site publishes them under `ir/native/`, as it does linear memory. GitHub's image
  has clang 20 to 22 installed.

Acceptance:

- On a sample over all of test262, each native verdict is the one of linear memory, or the difference is explained here.
- Rows of WasmGC and linear memory do not change. No other run than those with linear memory gets longer.
- The verdict code is not copied: one lane parameter in the pool, the runner and the publisher.

## Result (2026-12-27)

Every 160th file of all of test262, 335 files, compiled once for the three targets with the Temporal and Intl library
compiled beforehand (container with 4 cores, 3 workers, clang 18):

| | Pass | Fail | Compile error |
| --- | ---: | ---: | ---: |
| WasmGC | 332 | 2 | 1 |
| Linear memory | 332 | 2 | 1 |
| Native | 332 | 2 | 1 |

- Each file has the same verdict on the three targets. The message of one failure differs: V8 names the functions around
  a trap, the native program does not.
- The native programs took 1,199 s of worker time beside 2,293 s of compiling, so a run with linear memory takes about
  half longer in machine hours. 849 s of it are the tests of Temporal and Intl, whose programs are the largest. Alone on
  the machine an ordinary program takes 0.4 s, a large one 7 s, nearly all of it in clang.
- The time counts once a day, or when the linear backend changed (#9811). The merge queue measures no native programs.

## Limits

- `-O0` tests the translation of js2, not what LLVM's optimizer makes of it.
- A change of `src/native` alone starts no measurement. The next daily run has it.
