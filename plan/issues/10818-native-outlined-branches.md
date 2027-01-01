---
id: 10818
title: Keep outlined slow paths separate in native LLVM builds
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
goal: npm-library-support
related: [10590, 10633, 10647, 10666, 10713]
---

## Problem

The native splitter excludes outlined helpers from imports. Within a unit
LLVM can still inline a musttail call to the same helper. In the trained
TypeScript 5.9.3 checker at 4e8557882524 the wide reader reserves 144 bytes
of stack even on hits. In the earlier experimental build 418 the compiler
kept the helper separate. Isolate that difference on one identical LLVM
input with the same profile before drawing any conclusions about speed.

## Implementation Plan

- In `src/native/llvm-definitions.ts` reuse the existing outline prefix
  from `src/native/program-units.ts` to keep native LLVM definitions
  separate. Leave explicit WebAssembly target attributes alone.
- Share eligibility for importing a short function between ordinary
  split units and `src/native/command-sources.ts`. Preserve the two size
  budgets, one definition per symbol and the declaration at every use.
  Require a single prefix check, with no second pass over the bodies.
- In `src/native/function-to-llvm.ts`, suppress the conflicting loop
  request to force inlining at a call to an outlined target.
- Exercise a mutation across the tail call, an ordinary neighbor and
  an unrelated name in whole, incremental and split LLVM. Check emitted
  code and run the native program. Report size and timing separately.

## Verification

A forced numeric loop inline overrode the definition attribute during
review. Check both the ordinary reader and the outlined reader in one loop.
Both regressions failed before the respective fixes. On c8fd64c1f8f plus
this change, 43 tests passed in seven suites with allocation verification.
A separate review compiled the ten LLVM inputs from the two fixtures.
The output layer shrank by seven code lines.

For an isolated control, take the archived TypeScript 5.9.3 check-and-emit
build 418, program-15.ll (SHA-256 773d03b400873e1bdcf82a161c249536b538a2af232ddda207764be206aef3bf).
Remove only the noinline attribute on the outlined wide-key miss.
Compile both with the same LLVM 22.1.8 profile, -O3 and -mcpu=native.
The protected object reproduces the original object byte for byte.
Relink in the original order, reusing every other object unchanged.

| ARM64 output | Without protection | Protected |
| --- | ---: | ---: |
| Reader symbol span in bytes | 12,268 | 368 |
| Stack frame in bytes | 144 | 0 |
| Unit object bytes | 11,527,560 | 11,205,088 |
| Executable bytes | 147,159,240 | 146,928,072 |

Both executables matched all 21,738 UTF-16 code units in check mode,
then completed 12 calls with the expected length. This isolates one
attribute on archived input. Timing, memory and the effect across a fresh
build need a separate comparison. No Wasm compiler output changes.
