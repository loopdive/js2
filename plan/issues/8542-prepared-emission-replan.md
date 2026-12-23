---
id: 8542
title: "Prepared path: emission plans the physical setup a second time only as a self-check"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
- Keep one check, behind the existing switch `preparedValidationEnabled()` (`JS2WASM_VALIDATE_PREPARED`, on in
  vitest, off in the test262 workers): plan again from the record and compare the whole plan. It finds a planner that is
  not deterministic, and it no longer depends on the program using the number formatter.
- A planner that gives the same wrong plan twice passes that check. The faults of that kind which the deleted lines
  refused are refused by the reservations, on every compile (table below).

**What the deleted lines checked, and what covers it now**

| Deleted | Covered by |
| --- | --- |
| formatter support, layout and resources derived again | the whole-plan comparison |
| realm, invocation and closure description against the plan | nothing: the planner copies them from the packs of the record, or derives the closures with the same pure function |
| string resources against the plan: a resource key declared twice | `nativeStringSetup`, "duplicate resource declaration key" |
| a declaration in the plan alone | `reconcileNativeEmission`, "native declaration/reservation population mismatch" |
| an undeclared `typeKey` | `native-resource-declarations.ts`, "missing or substituted type key" |
| changed literal requirements | `reserveNativeProgramFoundation`, "string declaration differs from the retained input" |
| each pack was issued and belongs to this program and projection | `acceptPreparedIrProgram` passes the packs of one derivation on; the reservations still ask for issued packs |

### Acceptance criteria

- Module bytes are equal on the proving programs, with and without `JS2WASM_VALIDATE_PREPARED`.
- With the switch on, the tests of the Prepared path pass.
- Code quality: the function holds the ABI step and one check, and no import is left unused by the change.

## Result

2026-12-22, main `6609241946` with 8484, 8478 and 8518 merged (throwaway), against the same with this change. CPU seconds of a
compile, fresh processes in turn, 5 runs each, 4 cores under load, self-checks off, module bytes equal in every row.

| Program | Best | Median |
| --- | --: | --: |
| short test262 file with `assert.js`, `sta.js` | 3.8 → 3.6 | 3.9 → 4.0 |
| the first 950 lines of Acorn | 13.5 → 13.6 | 14.1 → 14.4 |
| `TypedArray/prototype/reverse/name.js` | 29.1 → 27.2 | 31.5 → 30.1 |
| the Temporal library with PlainTime | 11.8 → 11.8 | 12.6 → 13.0 |
| `temporalHelpers.js` with `assert.js`, `sta.js` | 75.4 → 69.3 | 82.9 → 74.5 |

Only the two largest programs gain more than the noise.

Bytes: the 805 proving programs of `scripts/prepared-byte-identity.mts` are equal to main, with
`JS2WASM_VALIDATE_PREPARED` on and off.
