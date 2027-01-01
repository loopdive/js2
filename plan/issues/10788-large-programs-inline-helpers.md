---
id: 10788
title: "Native: the files of a very large program get the bodies of short helpers"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [10633, 10705, 10713, 10549]
---

# #10788 — The files of a very large program get the bodies of short helpers

## Problem

A native program with more LLVM text than half of the longest JavaScript string is split into files (#10633). Each file
declared the functions of the others and got no body, so clang could not inline a runtime helper that another file owns.
`tsc` is such a program (820 MB of LLVM text, 4 files). Each read of `type.flags` made three to five calls for tests of a
few instructions. Where types are large, the native `tsc` was about three times slower than Node.

The two other ways to split a program (`command-sources.ts` for the CLI, `program-units.ts` for training with a budget)
already offer short bodies to clang (#10705, #10713).

## Implementation Plan

- `src/native/program-units.ts` splits a program that is too long as well, with its units of 64 MB and its imports.
  `programFiles` decides that.
- `src/native/command-modules.ts`, the third way to split, goes away.
- The tests that force a split share `tests/helpers/split-native-program.ts`.

Acceptance: a program that is split computes the same with and without optimization; one that fits into a file keeps its LLVM
text byte for byte; less code than before.

## Result

`tsc` 5.9.3 as a native program, clang 18 -O3, 4 cores, 12-31, both from the same linear module:

| | before | after | Node 25.9 |
|---|---|---|---|
| 2 files, best of 5 | 42.6 ms | 36 ms | 353 to 366 ms |
| 675 files, best of 4 | 2.91 s | 2.65 s | 1.93 s |
| `src/wasm/model` of js2, very large types | 43.7 s | 36.7 s | 14.7 s |
| native build | 905 s | 427 s | |
| program | 170.5 MB | 175.0 MB | |

The build is faster because clang takes 11 smaller files, three at a time, instead of 4. The output, the status and the files
that it writes are the same as Node's.
