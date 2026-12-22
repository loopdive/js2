---
id: 8542
title: "Prepared path: emission plans the physical setup a second time only as a self-check"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, backend
goal: ir-full-coverage
parent: 8538
related: [7380, 8538, 8539]
---

# Emission plans the physical setup a second time

Child 2 of 8538 (compile time of the Prepared path).

## Problem

`acceptPreparedIrProgram` derives the requirement packs and the physical plan and keeps them in a frozen record.
`prepareNativeEmission` then derived most of it again and compared: the formatter's manifest and support function, the
whole physical plan, the formatter layout and the formatter resources, and it asked for each pack whether it is the one
its neighbours name. Measured 2026-12-22 on main `6609241946`, one `--cpu-prof` run each, self-checks off: 5.4 s of
73.6 s for `temporalHelpers.js` with its harness, 2.7 s of 48.8 s for Acorn, 2.0 s of 31.6 s for
`TypedArray/prototype/reverse/name.js`.

No source program can make these comparisons fail. The record is private to the module and frozen, the plan is deeply
frozen, and both come from the same call. Issue 7380 (accepted by the project lead on 2026-11-19) names such checks
"currentness by re-derivation": they leave the production path, and their code is deleted.

## Implementation Plan

**Structure.** `prepareNativeEmission` in `src/ir/prepared-program/program-consumer.ts`. No new module.

- Delete the comparisons of the record with itself and with the plan (103 lines).
- Keep one check, behind the existing switch `preparedValidationEnabled()` (`JS2WASM_VALIDATE_PREPARED`, on in tests and
  CI): plan again from the record and compare the whole plan. It finds the one real fault in this place, a planner that
  is not deterministic. It covers more than before, because it no longer depends on the program using the number
  formatter, and every deleted comparison of the plan is part of it.

**What the deleted lines checked, and what covers it now**

| Deleted | Covered by |
| --- | --- |
| realm, invocation and closure description against the plan | the whole-plan comparison |
| formatter support, layout and resources derived again | the whole-plan comparison |
| each pack was issued and belongs to this program and projection | `acceptPreparedIrProgram` passes the packs of one derivation on; the reservations still ask for issued packs |

### Acceptance criteria

- Module bytes are equal on the proving programs, with and without `JS2WASM_VALIDATE_PREPARED`.
- With the switch on, the tests of the Prepared path pass.
- Code quality: the function holds the ABI step and one check, and no import is left unused by the change.
