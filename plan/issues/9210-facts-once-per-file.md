---
id: 9210
title: "Prepared path: the object flow keeps the symbols of names, and self-checks of the requirement packs run behind the switch"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [7380, 8538, 8839, 9187]
---

# Facts once per file, proofs behind the switch

A child of [8538](8538-prepared-compile-time.md), its row 2. It follows
[9187](9187-compile-only-what-is-read.md).

## Problem

Measured 2026-12-25 on the head of 9187, Node 24.24.0, 4 cores, self-checks off, one profile each:

- Acorn as a single file: 7.5 s in the object flow (`knownTypes`). It walks the file in 28 rounds and asks TypeScript's
  checker for the symbol of every name in each of them. For every property it converts the name to a number and back, to
  see whether it is an index.
- Acorn plus driver: `authenticateCensus`, `checkCurrent` of the number formatter and the first of two pairings in
  `pairOwnerOperations` check what this compile has just built (0.5 s together).
  `authenticateCensus` also compares a lifted function with its ABI entry, which no other check of a production compile
  does. Only a fault of the compiler can fail it. 1.9 s go into the frozen copy of
  the program, which defines each property with a descriptor.

Not a cause: Acorn's 535 functions with `__views` in the name (half of the module). The functions they come from are
forwarders of 57 bytes, so no body exists twice.

## Implementation Plan

| Module | Change |
| --- | --- |
| `object-flow/evaluation.ts` | the symbol of a name that is read or written is kept for the life of the `Evaluation`; the names of functions and classes are still asked for where they are made |
| `object-flow/objects.ts` | `isIndexName` converts only names that start like a number |
| `program/data.ts` | an enumerable property of a copy is assigned; `Object.freeze` locks it |
| `native-string-output-requirements.ts`, `native-number-format-requirements.ts`, `native-object-access-requirements.ts` | the three checks, and the identities that `metadataIdentityChecks` records for one of them, run with `JS2WASM_VALIDATE_PREPARED=1`, as #7380 decided for self-checks |

Acceptance: equal module bytes on the proving programs.

## Result

2026-12-25, one run each, two compiles at the same time. "Base" is main `41d010ca3`, "9187" that issue merged with it.

| Program | Base | 9187 | Head | Module |
| --- | --: | --: | --: | --- |
| Acorn as a single file, WasmGC | 58.5 s | 32.4 s | 31.1 s | 1,309,934 bytes, equal to base |
| Acorn plus driver, WasmGC | 40.0 s | | 34.3 s | 1,738,636 bytes, equal to base |
| Acorn plus driver, linear memory | 43.1 s | | 38.6 s | 2,195,166 bytes, equal to base |

The object flow takes 5.0 s instead of 7.5 s in the profile. The 805 proving programs give the same bytes as the base, with the
self-checks off and on.
`tests/issue-9210-round-facts.test.ts` covers the symbols, the index names and the copy.
