---
id: 11103
title: "Linear memory: LLVM takes programs whose text is longer than a string"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
goal: performance
related: [10170, 11093]
---

# Linear memory: LLVM takes programs whose text is longer than a string

With #11093 Octane's Mandreel compiles for linear memory too (33 minutes beside other builds). Then the step that hands
the module to LLVM stops with "RangeError: Invalid string length": the text of its 6,856 functions has 645 MB, and a
string of V8 ends at 512 million characters.

## Implementation Plan

- `moduleText` (`src/native/webassembly/module-text.ts`) gives the text in pieces, and `compileObject` writes them into
  the file one after the other. `libraryFor` takes pieces as well.
- The cache of LLVM objects takes the same pieces and hashes them one after the other.
- Acceptance: the same text as before, so the same modules; no second way for large programs.

## Result

- Tests: `tests/issue-10170-llvm-optimizer.test.ts` (one piece per function) and `tests/llvm-build-cache.test.ts` (the
  cache finds an object wherever its text was cut).
- The text of crypto, earley-boyer, navier-stokes, zlib and code-load is the same as before (same hash).
- Mandreel's text, 645 MB, reaches clang, which did not finish it in 29 minutes. Measured on one function (9.7 MB of
  text, 10,122 blocks): 77 s, of them 54 in "WebAssembly Fix Irreducible Control Flow", a pass of LLVM 18 whose time
  grows with the square of the blocks. LLVM can skip the pass, but nobody checks then that the loops are as it needs
  them, so js2 does not.
- So the Octane lane for linear memory leaves LLVM out for a module over 20 MB, and the row does not name it. Mandreel without LLVM and
  without Binaryen runs on linear memory: 1.8 to 2.7 s per run, warm, in Node 22 beside other builds (2 January 2027).
- As a native program Mandreel needs LLVM, which did not finish the first of eight parts in five minutes with -O3 nor with
  -O1. With -O0 the build takes 168 s, and a run 3.2 s. Above the same 20 MB the lane builds so.
- Both lanes name LLVM as `optimizer` only where it ran. The published file marks the others with `withoutLlvm`, and the
  Octane table says it under the name of the program, also for zlib and CodeLoad on linear memory (#11080).
