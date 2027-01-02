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
- Mandreel's text, 645 MB, reaches clang. How long LLVM needs for it is measured apart.
