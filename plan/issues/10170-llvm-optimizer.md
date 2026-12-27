---
id: 10170
title: "LLVM as an optional optimizer of modules for linear memory"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: optimizer
language_feature: none
goal: performance
related: [9357, 9027, 10126]
---

# #10170: LLVM as an optional optimizer of modules for linear memory

## Problem

A module for linear memory is a module like C's, and LLVM optimizes such code better than Binaryen does. Native programs
(#9357) already hand a finished module to LLVM. The same way could end in WebAssembly again: `optimizer: "llvm"` in
`compile()`, `--optimizer llvm` on the command line. Project lead, 2026-12-27: yes, as an option. Quick builds, WasmGC
and machines without LLVM stay as they are, and a build that asks for LLVM without having it fails.

## Implementation Plan

Only the functions go through LLVM. Memory, table, globals, data, exports and tags stay the module's own, so whatever a
host or a system call finds in the memory lies where it was. A trial that linked LLVM's whole output instead had to move
every address, because LLVM's data overlapped the program's.

- `src/native/machine.ts`: what LLVM's text for a function depends on besides the function: globals, addresses, memory
  size, calls by a table, attributes. `native-machine.ts` is a program for this machine, taken out of
  `function-to-llvm.ts`; `webassembly/wasm-machine.ts` is a function that stays WebAssembly. The translation of the
  instructions exists once.
- `src/native/clang.ts`: finding and running clang, out of `build-executable.ts`.
- `src/native/webassembly/`: `module-text.ts` writes the text, `optimize-module.ts` runs `clang -c`, `join-object.ts`
  puts the functions of the object file into the module with `emitLinked` of `src/link/`, `border.ts` makes the
  functions that a host calls.
- Exceptions: as in native programs, an exception on its way is a value in a global and calls are followed by a test.
  An exported function that may throw gets a function in front of it that really throws.
- Tail calls between different signatures: `tail-calls.ts`. LLVM keeps a tail call for sure only between equal
  signatures, so any other goes through a relay with the caller's signature, which calls the function under a second name, because
  LLVM also makes a plain call where it knows the result. The arguments that do not fit wait in
  globals of the module.
- `applyOptimize` runs LLVM before Binaryen, which makes the result smaller and adds the branch hints.
- Quality: no second translation of instructions, no second linker, no second search for clang; native programs keep
  their LLVM text byte for byte.

## What did not work

- **Inline assembly for globals without `sideeffect`.** The attribute `memory(inaccessiblemem: …)` is enough for LLVM's
  optimizer, but its backend does not read it and moved a read behind a write. Small programs passed, one with `Map`,
  classes and `JSON` crashed.
- **LLVM's own variables in address space 1** (they become `global.get`): the optimizer merges two stores into one with
  a chosen address, and the backend stops with a fatal error (LLVM 18).
- **`tail call` without `musttail`.** LLVM merges the places where a function returns, and what stands in front of the
  merged one is a plain call: 300,000 calls from method to method overflowed the stack.
- **`-O3`**: 5 to 18 % larger than `-O2`, a longer build and no faster program. So levels 2 to 4 are all LLVM's `-O2`.

## Results

2026-12-27, programs compiled by main f4ef8f86d with PRs 9901 and 9928, clang 18.1.3, Node 22.24, a shared machine with 4 cores. Median ms of
`run(n)` over 16 rounds in turns, all with the same results:

| Program | own optimizer | LLVM, then `wasm-opt` | size |
|---|---|---|---|
| iter | 32.0 | 14.1 | 130 → 218 KB |
| bintrees | 44.1 | 25.9 | 29 → 43 KB |
| richards | 34.1 | 22.1 | 166 → 252 KB |
| strings | 37.6 | 24.4 | 113 → 159 KB |
| dict | 38.7 | 28.3 | 90 → 142 KB |
| json | 41.9 | 31.8 | 117 → 189 KB |
| regexp | 19.3 | 15.0 | 139 → 207 KB |
| mapset | 13.8 | 11.2 | 85 → 133 KB |
| poly | 63.8 | 53.6 | 98 → 158 KB |
| sha256 | 47.8 | 45.1 | 26 → 37 KB |
| nbody | 44.2 | 42.6 | 35 → 46 KB |
| arrays, mandelbrot, fib | equal | equal | |
| closures | 44.8 | 48.6 | 58 → 90 KB |

Acorn parsing its own source, median of the last 20 of 40 rounds, two runs: 28 ms → 22 to 23 ms, best 22 → 16. Size
2.50 → 3.44 MB. The LLVM step takes about 40 s of one core, `wasm-opt` alone 6 s.

- Every number and vector instruction with edge values gives the bits that V8 gives for the original module
  (`tests/issue-9357-native-instructions.test.ts`).
- An access that the program uses and that lies outside the memory, a division and a conversion trap as before, but
  the message may become `unreachable`. LLVM leaves out what nobody uses: a read or a conversion without a use, a fill
  or copy of 0 bytes, or a copy of bytes onto themselves does not trap, what a function wrote shortly before a trap may
  be missing in the memory, and `(x - 4) + offset 4` is `x`, also for an `x` of 0. The 16 programs, Acorn and the tests
  gave the same results all the same.
- The LLVM text of native programs is identical to main's for five modules (JSON, iterators, regular expressions,
  richards, Acorn).

## Not covered

Source maps, several memories, tables that a host sees, references as values, and imports besides those of WASI are
refused with an error. So are the option values and combinations with which LLVM would be left out. An exception that a
host's own WASI function throws passes by the handlers of the program.
