---
id: 8962
title: "IR path: compile time grows with the square of the program (large classes, async generators)"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: spec-completeness
related: [7354, 8908]
---

# #8962 — Compile time of large programs on the IR path

## Problem

In CI's IR run of main `cbb0964c` (2026-12-24), 76 ES2022 files outside Temporal time out while compiling:

- 12 `language/identifiers/start-unicode-*-class*.js`: one class with 4,000 to 8,000 private fields;
- 64 `language/*/class/elements/*-static-async-generator-method-*.js`: many async generator bodies.

They compile correctly without a time limit. CPU profiles name steps that search a whole list once per row of
another list. For `start-unicode-9.0.0-class.js` (85 s in total):

| Step | Time | Search |
| --- | ---: | --- |
| `verifyEmissionSchedule` | 36 s | the effects of every pair of instructions |
| `nativeSlots` | 10 s | every binding for every declaration, and the reverse |
| `privateFieldsBeside` | 10 s | the class's fields for every access |
| `emittedProgramBindingIndex`, `nativeStringSetup` | 2 to 3 s | the emitted bindings; the planned bindings |

For an async generator file (26 s in total): `planCall` 3.5 s, `callableCarried` 2.7 s, `sourceOf` in
`prepareIrProgramAbiEntries` 2.1 s, `preparedIrProgramOwner` 1.5 s.

## Implementation Plan

Replace each repeated search by an index built once; the rows found and their order stay the same.

- `src/shared/contracts/rows-by-key.ts` (new): the rows of each key. Used by the native slot census and the ABI index.
- `src/ir/program/abi-entry-index.ts` (new): the lookups of a sealed program's ABI entries, for all frames, and for the
  physical plan and presentation, which each built their own map of the same entries.
- `verifyEmissionSchedule`: stop the inner loop where no later instruction executes at or before the outer one. The
  check stays independent of the scheduler and reports the same violations.
- `preparedIrProgramOwners`: the owner lookup for a pass over all units; `preparedIrProgramOwner` asks it once.
- `callableCarried` takes whether the callable is a closure body instead of searching the functions for it.
- `privateFieldsBeside`: the index of each field, kept per class.

Acceptance:

- Correctness: the 805 programs of `scripts/prepared-byte-identity.mts` give the same bytes; the 76 files pass.
- Quality: no second index beside `abiEntryIndex` in the files touched, no new option or limit, each search replaced and not wrapped.

## Result (2026-12-24, container with 4 cores)

- All 76 files pass with CI's limits (30 s per compile, 1,024 MB per worker), four at a time.
- `start-unicode-9.0.0-class.js`: 17 s instead of 81 s. An async generator file under the profiler: 18 s instead
  of 30 s.
- All 805 comparison programs give the same outcome and bytes as on main `69c478d38`.
- Temporal does not gain: its profile is flat. Its time limits are #8908.
- Left as they are, because no profile shows them: the search per module alias in `prepareIrProgramAbiEntries` and the
  order check per new row in `FrameDeclarations.add`.
- Not fixed: the eight class files of Unicode 16 and 17, whose characters TypeScript's scanner does not know.
