---
id: 8748
title: "Prepared compile: one walk over a function's instructions for all demand readers"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ci-hardening
related: [7380, 8657, 8704, 8726]
---

# #8748: Prepared compile: one walk over a function's instructions for all demand readers

## Problem

With the self-checks off, every instruction is still visited about 42 times per compile: 11.0 M visits of 265 k
instructions for `TypedArray/prototype/reverse/name.js`, 22.5 M of 542 k for a Temporal file. Measured 2026-12-23 on main
277c559c with PRs 8620, 8646, 8571 and 8601 merged locally. Share of the visits, `reverse/name.js`:

| Walk                                                        | Share |
| ----------------------------------------------------------- | ----- |
| `computeLiveValues` (dead code; a separate question)        | 9.6 % |
| `assertPreparedIrProgramPopulation`                         | 8 %   |
| `irProgramRuntimeDemands` (`program/runtime-demands.ts`)    | 8 %   |
| `irNumberFormatDemandOwners` (`program/runtime-support.ts`) | 7.5 % |
| `collectVectorCallableDemands`                              | 7.5 % |
| `deriveNativeVectorResourcePlan`                            | 4 %   |

Two causes, read from the code of main 9992f304:

1. **One question, one walk.** `irProgramRuntimeDemands(fn)` asks ten questions, nine of them with its own copy of the same
   three loops (functions, block and async state bodies, nested instructions).
2. **The same functions again.** `assertPreparedIrProgramPopulation` runs eight times in a compile; at three points it
   repeats on functions that have not changed since the call before.

## Does the program change between the readers?

| Stage in `prepareTypedIrProgram`       | Functions                           | Readers there                                                       |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| 1. admission                           | the input's                         | population                                                          |
| 2. after the async step                | rewritten where async or a regexp   | population (3 times), native async, vector, runtime callables       |
| 3. after inlining                      | rewritten                           | population                                                          |
| 4. after the optimiser                 | final                               | population (2 times), number format, native async, vector, callables |
| 5. after the freeze                    | a frozen copy of 4, same content    | population, runtime demands, native async, vector, features         |
| 6. consumer                            | the frozen ones                     | vector resources and the native censuses                            |

Between two readers of one stage nothing is written (#8726 made that a tested rule), so a stage needs one walk.

## Implementation Plan

**Structure:** one walk with a list of readers, each reader in the module that owns its question today. No cache keyed by
an object.

- `src/ir/program/body-readers.ts` (new, the only new module): `forEachBodyInstruction` is the one definition of "all
  instructions of a function"; `readBodies(functions, readers)` hands each of them to every reader of a record and returns
  the answers under the same names. A reader is `{ read(instruction), result() }`.
- **Step 1, this issue's first PR:** the ten scans of `runtime-demands.ts` become readers without loops of their own;
  `irProgramRuntimeDemands` is one `readBodies` call. The provider census asks its five questions in one walk too
  (`irNativeStringDemands`). The single questions stay for the direct path, each as one line over its reader.
  `regexp-literal-support.ts` and `runtime-manifest.ts` use `forEachBodyInstruction` in place of their own loops.
  `irGeneratorNumberBoxDemand` needs value types and walks generators only; it stays.
- **Step 2, own issue:** at stages 2, 4 and 5 the native async, vector, runtime callable and number format readers join one
  walk. Refusals must keep their order: today an async error in a function precedes a vector error in the same function.
- **Step 3, own issue:** the repeated population checks of stages 2 and 4 go where the same functions were just checked.

`src/legacy/ir-bridge/integration.ts` still holds three copies of the loops (`unsupported…Intrinsic` and its
neighbours); they stop at the first hit and belong to the direct path, so they stay.

Not here: `computeLiveValues`, the verifier, `irNativeAsyncCallableDeclaration` (offered to another lane).

### Acceptance criteria

- Byte-identical output for the 805 programs of `scripts/prepared-byte-identity.mts`, self-checks off and on; same
  refusal texts.
- Visits per instruction and time before and after for the three programs of #8726.
- Quality: `runtime-demands.ts` gets shorter, no loop over bodies is left in it, one definition of "all instructions of a
  function".

## Results

This is a simplification first; the gain in time is small.

- **Walks:** `irProgramRuntimeDemands` takes one walk per function in place of nine, the census one in place of five.
- **Time**, measured in the review on `TypedArray/prototype/reverse/name.js` (self-checks off): the runtime demands take
  37 to 45 ms in place of 118 to 132 ms. The census, 47 ms before, takes 23 to 26 ms in the review's prototype of the one
  walk used here. Together about 0.1 s of a compile of about 16 s, under 1 %. On
  `Temporal/PlainTime/prototype/add/name.js` with the library the difference is not visible in whole compiles of about
  40 s: five alternating pairs, with either version loaded first, differ by less than their own spread.
- **Same output:** 805 programs of `scripts/prepared-byte-identity.mts` byte-identical. They are compiled without the
  Test262 runner's `exceptionKindExport`, so the internal GC finalization runs in them.
- **Repaired on the way:** "forwards every scanner" in `tests/issue-3518-runtime-demand-abi-owner.test.ts` was red on
  main since a newer scanner did not join the compatibility module. It now checks that each old name is the same function.
