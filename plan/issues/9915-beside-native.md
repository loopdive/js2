---
id: 9915
title: "One compile gives a command for WasmGC, for linear memory and as a native program"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: cli
goal: test262-conformance
sprint: current
related: [9668, 9824, 9357, 9904]
# 2026-12-27: options and result fields of the compiler are declared in index.ts; compiler.ts collects what the
# preparation tells and hands it on; the command line reads the option in the one place that reads all others;
# program-source.ts declares the one new input of the preparation.
loc-budget-allow:
  - src/index.ts
  - src/compiler.ts
  - src/cli.ts
  - src/ir/prepared-program/program-source.ts
---

# Native programs as third target of one compile

The project lead asked for native compilation as a third target of the compile that already gives WasmGC and linear memory,
for the test262 score (#9904) and for the benchmarks (2026-12-27). Benchmark programs are commands that print, so they need
WASI, which `besideLinear` (#9824) refused.

## Problem

A program prepared for WasmGC lacks steps that only a preparation for linear memory takes: loops calculated in 128-bit
vectors, searches that compare in runs, and objects that live only within a call. #9824 promises that its second program is
the one a compile for linear memory gives, but a loop over typed arrays gave another, slower one.

## Implementation Plan

- `src/ir/prepared-program/linear-only-steps.ts`: tells which of these steps would have changed the program, by asking the
  passes themselves. The preparation calls it only for a compile that asks for linear memory too.
- `linearResult` answers with the shared program only where nothing is lacking. Otherwise linear memory is compiled on its
  own. A native program takes no 128-bit vectors (clang makes wider ones), so it lacks nothing from the first step.
- `linearMemoryOf(options)` in `target-profile.ts` is the one place that says how options become those for linear memory.
- `besideLinear` with target `wasi`, and `besideNative`, only with `wasi`. On the command line `--beside-native`, which
  builds the program with the code of `--native`.

## Acceptance

- Each of the three modules has the bytes of a compile of its own, also with such a loop and such objects.
- The full test262 run compiles no more programs twice than before.
- Quality: no step is described a second time; the direct path refuses both options in one place.

## Result (2026-12-27, 4-core cloud container, not optimized, compiler from source)

| Program | One call for three | Three calls |
| --- | ---: | ---: |
| Prints a text, a Map and a sorted array | 6.6 s | 5.4 + 6.2 + 5.6 s |
| A loop over typed arrays, linear memory on its own | 16.4 s | 6.8 + 7.1 + 6.5 s |

Optimized (`-O`, Node 25.9), the npm package semver takes 220 s in one call and 98 + 79 + 193 s in three, with the same
bytes for linear memory and native: these two start from one module, which Binaryen now optimizes once.

Of 99 programs of the test262 runner (95 files of all parts and 4 of Temporal and Intl on the compiled library) none
lacked a step, so the full run keeps its time.

## Limits

- `--native-webgpu` needs `--native`: the program for WasmGC cannot reach a graphics processor, and it would fail first.
- A program that lacks a step other than the wide loops is compiled three times when both other targets are asked for.
- With `-O` Binaryen optimizes the module for WasmGC and the one for linear memory each on its own.
- Programs that export functions to JavaScript are still compiled twice with target `standalone`.
- #10016 fills a number buffer with one instruction from 96 elements on for WasmGC and from 64 on for linear memory. A
  shared module would keep the 96. That follows from the code; the programs tried had the bytes of a compile of their own.
