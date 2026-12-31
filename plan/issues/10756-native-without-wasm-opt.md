---
id: 10756
title: "Native builds do without wasm-opt"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 9038
related: [1950, 10056, 10733]
---

# #10756: Native builds do without wasm-opt

## Problem

`js2 app.js --native` optimized the program twice: Binaryen's `wasm-opt -O3` over the module, then clang `-O3` over the
LLVM text made from it. `console.log({ a: 1, b: [1, 2] })` took 27 s on a cloud box with four cores (2026-12-31, main
127e9df588, clang 18): js2 itself 6 s, `wasm-opt` 10 s, clang 11 s. clang inlines, folds and removes dead code itself.

## Implementation Plan

- `src/cli.ts`: the level that `wasm-opt` gets without a flag is chosen where the options of the compile are put
  together. It is none for a native build, and 3 for every other one.
- Whoever prefers a fast or a small program to a short build keeps `wasm-opt`: `-O`, `-O1` to `-O4`, `--prefer fast`,
  `--prefer compact` and `--train`. The level of clang does not change: `-O0` and `--prefer quick-build` alone turn it
  off.
- The API and the benchmark builds (#10056) name their level themselves and stay as they are.
- `docs/cli.md` and the help text say so.

### Acceptance criteria

- A native build without a flag does not start `wasm-opt`; with `-O2`, `--prefer fast` or
  `--prefer compact` it does.
- Modules keep their bytes.
- Octane is measured with and without `wasm-opt`, and the docs name what a program can lose.

## Result

Octane as native programs on a cloud box with four cores, clang 18, 2026-12-31, main 127e9df588 (navier-stokes, splay
and earley-boyer: 383d9596). Best of 3 processes with
8 samples each (Splay: 4), in ms per run. Build: the Wasm step and clang together, three builds side by side.

| program | with `wasm-opt -O3` | without | time | build with | build without |
| --- | --- | --- | --- | --- | --- |
| richards | 0.0745 | 0.0730 | 0.98 | 11.3 s | 9.9 s |
| navier-stokes | 3.52 | 3.54 | 1.00 | 18.6 s | 15.2 s |
| deltablue | 0.170 | 0.176 | 1.03 | 14.1 s | 11.7 s |
| raytrace | 0.333 | 0.334 | 1.00 | 16.5 s | 12.8 s |
| crypto | 2.87 | 3.01 | 1.05 | 69.7 s | 57.6 s |
| splay | 0.223 | 0.223 | 1.00 | 14.2 s | 12.8 s |
| regexp | 13.41 | 12.78 | 0.95 | 161 s | 59.8 s |
| earley-boyer | 57.6 | 65.0 | 1.13 | 196 s | 166 s |
| box2d | 4.20 | 4.13 | 0.98 | 51.4 s | 45.4 s |

The geometric mean of the times is 1.01. The programs without `wasm-opt` are up to 12 % larger.

earley-boyer: without `wasm-opt` the program runs 6 % more instructions (callgrind, 5.88 against 6.22 billion for 6
runs), spread over its own functions and the runtime. js2 gives clang a large program in up to 16 parts, but that is not
the reason: as one part, or with longer bodies shared between the parts, it takes 69 to 70 ms as well. So `wasm-opt`
stays for builds that ask for a fast program.

A CommonJS file (`.cjs`) that calls a sloppy function without a receiver gets `this` as `undefined`; the same text in a
`.js` file is right. And a native Splay with thousands of runs in one call fills the 4 GB of its memory and stops. Both
happen with `wasm-opt` too and are no part of this issue.

`tests/issue-6794-cli.test.ts` did not know the two flags of #10652 and was red on main; it knows them now.
