---
id: 10126
title: "Branch hints are lost on linear memory where a program uses vectors, and native programs ignore them"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: emit
language_feature: none
goal: performance
related: [8977, 9402, 9460, 9357, 9781]
---

# #10126 — Branch hints reach every program

## Problem

Issue 8977 tells the engine which way each branch usually goes. Two kinds of programs got nothing of it (main
bb94d9d0d2, 2026-12-27):

- **Linear memory with a regular expression, or a search in a typed array.** Since issue 9781 their modules hold
  `i16x8.splat`. The decoder listed ten vector instructions, that one not among them. `optimize.ts` ships a module that
  it cannot decode without hints, and says nothing. Acorn is one of these programs.
- **Native programs.** The translation to LLVM skipped the section with the hints.

Cachegrind counted about 11 million misses of the instruction cache for one parse of Acorn's own source as a native
program: rarely used code stood between the code that always runs.

## Implementation Plan

- `src/wasm/code-immediates.ts`: the table of vector instructions has all of them by ranges, as those of the GC and of
  the other prefixed instructions have. The three share one table by prefix, `PREFIXED`, and one arm of the decoder;
  `isDecodedPrefixedOpcode` replaces the three bounds that `branch-hints.ts` repeated.
- `src/emit/branch-hint-section.ts`: `decodeBranchHints` reads the content of the section, for `readBranchHints` and for
  the native translation, which has no `WebAssembly.Module`.
- `src/native/decode-module.ts` keeps for each function what its conditions usually are, by the place of the
  instruction. `function-to-llvm.ts` writes `if`, `br_if`, traps and unwinding through one method, `#fork`, with LLVM's weights.
- `src/emit/static-branch-hints.ts`: a `br_if` that takes a value along was always taken for the usual case. That is
  right for the result of a quick test (`x != exception`; 2,341 of 2,510 places in Acorn). Most others take a constant along
  because a check failed: an index that is no integer, a view without a buffer. Those are rare now, like any other `br_if`.

Correct when: every vector instruction that js2 writes is decoded to its end; a program with a regular expression has
hints; the hints stand at the right branches in LLVM's text, also behind imports and locals; the programs answer the same.
Clean when: one table and one arm for the prefixed instructions, one reader of the section, one place that writes a branch with weights.

## Result

Milliseconds, 2026-12-27, x64, Node 25.9.0, clang 18, shared box with 4 cores, the least of several runs. "Before" is the
same module without hints.

| Acorn parses its own source | before | after | V8 |
|---|---|---|---|
| linear memory | 25.6 | 20.0 | 9.1 |
| native | 18.1 | 15.5 | 9.1 |

Fifteen small programs, time after divided by time before:

- Linear memory: iterators 0.83, objects (richards) 0.86, trees 0.90, regular expressions 0.91, texts 0.94, maps 0.95; the
  others 0.97 to 1.02.
- Native: trees 0.92, closures 0.93, JSON 0.95, iterators 0.96, richards 0.97, texts 0.97, regular expressions 0.98;
  `poly` 1.05 and the recursive Fibonacci 1.09 are slower, the others 1.00 to 1.02. For Fibonacci the rule that calls the only call
  of an `if` rare is wrong: the call is the recursion.
- With the old rule for `br_if`, SHA-256 was 1.08 and maps 1.06 as native programs.

Tried and dropped: weights of 3, 8 and 32 to 1 for the hints instead of 2,000 to 1 (SHA-256 and maps stayed slower);
aligning loops and blocks to 32 bytes (no change).

WasmGC modules had their hints and stay byte-identical.

## Review

A reviewer with fresh context compared every vector instruction with what V8's validator needs, followed all 16,222 hints
of a program into LLVM's text and ran a module with three memories, dead code and lanes: no wrong program and no misplaced
hint. Fixed after it: tests for lanes and relaxed instructions, an error that names the unknown instruction, a type that
was written twice.

Left on purpose:

- Fibonacci's loss as a native program. The reviewer's typed `fib(41)` got 9 % faster with the same hints. The rule about
  the only call is right in 77 % of the cases (issue 8977), and a call of the function itself cannot be told from the
  opcodes that the rules see.
- `src/link/instructions.ts` has a table of vector immediates, too. That one is for the linker and the native translation;
  joining both is work of its own.
