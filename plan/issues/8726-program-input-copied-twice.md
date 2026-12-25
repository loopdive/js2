---
id: 8726
title: "Prepared compile: the program input is copied twice and nobody writes to it"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ci-hardening
related: [7380, 8657, 8704, 8735]
---

# #8726: Prepared compile: the program input is copied twice and nobody writes to it

## Problem

`prepareWholeIrProgram` hands the typed program from the source stage to the preparation. On the way the whole graph (IR,
inventory, startup, allocation sites) is copied property by property twice in a row:

1. `captureTypedIrProgramInput` copies it (`AllocSiteRegistry.capturePreparationData`);
2. `prepareTypedIrProgram` copies that copy again (`ownTypedIrProgramInput`).

A third copy, of the allocation sites alone, is made when the consumer restores them (`preparedAllocationSites`).

Profile with the self-checks off, main 277c559c with PRs 8620, 8646, 8571 and 8601 merged locally, Node 25, 2026-12-23,
median of 3 rounds:

| Copy                                    | `TypedArray/prototype/reverse/name.js` (16.4 s) | Temporal `PlainTime/prototype/add/name.js` (33.7 s) |
| --------------------------------------- | ----------------------------------------------- | --------------------------------------------------- |
| `captureTypedIrProgramInput`            | 0.63 s                                          | 1.15 s                                              |
| `ownTypedIrProgramInput`                | 0.47 s                                          | 1.33 s                                              |
| `preparedAllocationSites`               | 0.11 s                                          | 0.25 s                                              |

## Who can still change the input

- **Between the two copies:** nobody. `prepareWholeIrProgram` calls one after the other and drops the source.
- **During the preparation:** nothing was found. The allocation registry took the snapshot's rows as its own, and
  `retypeToCarrierForm` assigned `entry.site` inside such a row, but only the source stage calls it
  (`legalizeDynamicAllocations`), before the preparation. (Corrected 2026-12-23 with #8782.) Every other change
  (`alias`, `retire`, `annotate`) already replaces the row or a map of the registry's own.
- **Measured:** a run with no copy that compared the input before and after the preparation, over the 805 programs of
  `scripts/prepared-byte-identity.mts`: no difference. That set has no async function, generator, regular expression
  literal or number format, so `tests/issue-8726-preparation-leaves-its-input.test.ts` compares the input of one program
  of each kind, including an object frozen in place.
- **After it:** the published program is a frozen copy (`freezePreparedIrValue`), as before. (Since #9451 its functions
  are the preparation's own, frozen in place.)

## Implementation Plan

- `src/ir/analysis/alloc-registry.ts`: `retypeToCarrierForm` replaces the row like its siblings. With that a registry
  never writes to a row it was given, so `fromOwnedSnapshot` (which demanded the caller's own copy) becomes
  `overSnapshot`.
- `src/ir/prepared-program/program-source.ts`: `captureTypedIrProgramInput` returns the fields themselves with
  `allocations.snapshot()`.
- `src/ir/program/input.ts`: `ownTypedIrProgramInput` owned nothing any more. It becomes `admitTypedIrProgramInput`: the
  same structural checks on the input itself, result: the registry. An accessor among the checked fields is still refused
  before it is read. Not refused any more: executable or odd data deeper in the graph that no later stage copies, for
  example a function in a `callables` row. The freeze at the end of the preparation still refuses it in the IR, startup
  and inventory. The input contract (`src/ir/program/input-contracts.ts`) leaves such objects out of scope.
- `src/ir/program/prepared-allocations.ts`: reads over the frozen snapshot, no copy.
- No flag, no cache, no new module.

`fromSnapshot`, `restorePreparationData`, `captureSnapshot` and `capturePreparationData` have test callers only after
this. Removing them is #8735.

### Acceptance criteria

- Byte-identical output for the 805 programs, checks off and on.
- A test fails when a registry writes to a row of the snapshot it was given.
- Quality: fewer lines in `src/`, no second way to admit an input.

## Results

Measured 2026-12-23 on main 277c559c with PRs 8620, 8646, 8571 and 8601 merged locally, Node 25, self-checks off, one
process that alternates between before and after. Median wall time; the binaries are identical in every pair.

| Program                                             | Rounds | Before | After  | Saved |
| --------------------------------------------------- | ------ | ------ | ------ | ----- |
| `language/expressions/addition/S11.6.1_A1.js`       | 9      | 2.65 s | 2.42 s | 8 %   |
| `TypedArray/prototype/reverse/name.js`, first run   | 7      | 17.1 s | 15.0 s | 12 %  |
| the same, second run                                | 7      | 21.7 s | 18.4 s | 15 %  |
| Temporal `PlainTime/prototype/add/name.js`, first   | 3      | 35.2 s | 33.3 s | 6 %   |
| the same, second run                                | 5      | 44.2 s | 40.2 s | 9 %   |

The machine was slower in the second run and other tests ran beside parts of the first, so only the pairs compare.

- 805 programs of `scripts/prepared-byte-identity.mts` against main 277c559c: identical, self-checks off and on.
- 141 test files around the input and the registry: no test fails that does not also fail on main 277c559c.
- After merging main at 41645896: the 805 programs are identical again, self-checks off.
- `src/`: 43 lines added, 54 removed.

## Tests that changed

Tests that required a different object (`not.toBe`) lost that line; the new test requires an unchanged input instead. It
fails when a pass writes to an async or generator function, when an input array is frozen in place, and when a registry
writes to a row (three mutants). `issue-8539` counted calls of `fromSnapshot`, which the compiler no longer calls; it now
counts `overSnapshot` and requires exactly one. The source-free admission test encodes the packet again after the
registry changed. The refusals (foreign fields, accessor, counters, global storage) are kept.

Six tests in two of the changed files already failed on main and are repaired here. `issue-3518-typed-program-preparation`
spied on the re-exports `src/ir/verify.ts` and `src/ir/verify-alloc.ts`, which the program checks no longer import since
#8181. `issue-3518-typed-program-source-free` expected one allocation site where an object literal now makes three; it
compares with the packet's own count.
