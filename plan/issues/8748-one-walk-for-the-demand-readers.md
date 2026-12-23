---
id: 8748
title: "Prepared compile: one walk over a function's instructions for all demand readers"
status: in-progress
sprint: current
created: 2026-12-23
updated: 2026-12-23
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
277c559c with PRs 8620, 8646, 8571 and 8601 merged locally. Share of the visits' time, `reverse/name.js`:

| Walk                                                        | Share |
| ----------------------------------------------------------- | ----- |
| `computeLiveValues` (dead code; a separate question)        | 9.6 % |
| `assertPreparedIrProgramPopulation`                         | 8 %   |
| `irProgramRuntimeDemands` (`program/runtime-demands.ts`)    | 8 %   |
| `irNumberFormatDemandOwners` (`program/runtime-support.ts`) | 7.5 % |
| `collectVectorCallableDemands`                              | 7.5 % |
| `deriveNativeVectorResourcePlan`                            | 4 %   |

Two causes, read from the code of main 9992f304:

1. **One question, one walk.** `irProgramRuntimeDemands(fn)` asks ten questions, each with its own copy of the same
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

- `src/ir/program/body-readers.ts` (new, the only new module): `readBodies(functions, readers)` walks block bodies, then
  async state bodies, and hands every instruction to every reader. A reader is `{ read(instruction, position), result() }`
  and starts anew for each function.
- **Step 1, this issue's first PR:** the ten scans of `runtime-demands.ts` become ten readers without loops of their own;
  `irProgramRuntimeDemands` is one `readBodies` call. The exported single questions stay for
  `prepared-provider-census.ts` and the direct path, each as one line over its reader. This removes the ten copies of the
  loops. `irGeneratorNumberBoxDemand` needs value types and keeps its own walk unless a `gen.setReturn` was read.
- **Step 2, own PR:** at stages 2, 4 and 5 the native async, vector, runtime callable and number format readers join one
  walk. Refusals must keep their order: today an async error in a function precedes a vector error in the same function.
- **Step 3, own PR:** the repeated population checks of stages 2 and 4 go where the same functions were just checked.

Not here: `computeLiveValues`, the verifier, `irNativeAsyncCallableDeclaration` (offered to another lane).

### Acceptance criteria

- Byte-identical output for the 805 programs of `scripts/prepared-byte-identity.mts`, self-checks off and on; same
  refusal texts.
- Visits per instruction and time before and after for the three programs of #8726.
- Quality: `runtime-demands.ts` gets shorter, no loop over bodies is left in it, one definition of "all instructions of a
  function".
