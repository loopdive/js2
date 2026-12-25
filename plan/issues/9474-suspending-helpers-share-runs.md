---
id: 9474
title: "A suspending body makes one function per instruction: 30,000 functions in one bundle"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: async, generators
goal: performance
related: [8038, 8128, 8538, 9444, 9451, 9459]
---

# #9474: helpers of a suspending body that stand next to each other are one function

## Problem

The generator producer (`src/ir/async/async-linear-prepare.ts`), which also prepares standalone async functions, lifts
each ordinary instruction into a derived helper, a function of its own. One `for await` loop is about 1,100 of them.
Each helper also claims the value numbers of the whole body, and passes keep tables of `valueCount` entries.

Measured on 2026-12-25 on main e2e8a41cca plus PRs 9186, 9281, 9293 and 9305, on the IR before the middle end:

| Input | Functions | of them under 20 instructions, from a suspending body | Sum of `valueCount` |
| --- | --: | --: | --: |
| lodash 4 | 1,012 | not counted | 343,000 |
| WebTransport server bundle (78,000 lines) | 40,636 | 29,220 | 510,292,352 |

Of the bundle's 29,220 the most come from 13 async generators of the Node stream polyfill with 2,100 to 4,200 each.

## Implementation Plan

- New module `src/ir/async/suspending-helper-groups.ts`, which owns the question of which instructions share a helper.
  `fuseInstructions` (#8137) moves there from the producer.
- A **run** is a stretch of instructions of one buffer that neither suspend, nor write a slot, nor are taken apart, of
  which the rest of the body reads at most one value. It is one helper. A run moves nothing, so it needs no proof about
  effects. It is built from its end: the readers of a value follow it, so whether a value is read outside the run is
  known when the run reaches it.
- A constant that only helpers read is no plan value any more: each helper already defines the constants it reads.
- `src/ir/core/own-numbers.ts` numbers a helper's values from zero.
- The host lane's async profile keeps one helper per instruction.
- Reuse: `inlinedPrefix`, `makeHelper` and `overFrameFields` stay the one way a helper is made. Removed:
  `rematerializes`, which repeated what a constant is.

## Acceptance criteria

- The programs of the generator and async tests behave as before.
- The number of helpers of a `for await` loop falls clearly, and no program gets larger.
- Quality: the producer gets shorter, and one module decides what shares a helper.

## Result

Measured on 2026-12-25, main 89807192de against this change, with Node 24 for the compile and Node 25 for the run:

| Program | Wasm before | after | Run before | after |
| --- | --: | --: | --: | --: |
| `for await` in an async generator and its caller, 4 lines | 198,597 | 92,418 | under 1 ms | under 1 ms |
| async generator with 60,000 steps read by `for await` | 231,236 | 190,388 | 326-329 ms | 293-321 ms |
| async function with 300,000 awaits | 117,347 | 116,320 | 280-287 ms | 277-279 ms |
| sync generator with 3,000,000 yields | 76,413 | 75,202 | 549-557 ms | 545-558 ms |

- All print what Node prints.
- `scripts/prepared-byte-identity.mts`: all 805 programs are byte-identical to main. None of them suspends.
- test262 on the IR path, 686 files drawn from the async, generator, `for await` and `Array.fromAsync` directories: 664
  pass. The other 22 fail on main e1e2de997b too, with the same status. The run was made before the fix of the review
  finding below.
- 18 test files of generators and async functions: all 158 tests pass. Four expectations on the number and content of
  helpers changed in issues 8038, 8125 and 8318.
- The review found one wrong case, fixed and pinned: a constant that is no plan data (`NaN`) between two instructions
  of a run ended the run early.
