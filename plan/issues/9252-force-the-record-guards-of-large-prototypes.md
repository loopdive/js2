---
id: 9252
title: "Force the record and receiver checks of large prototypes to miss"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: test
area: codegen
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
depends_on: [9022]
related: [7983, 8084, 8393]
---

# #9252 — force the record and receiver checks of large prototypes to miss

## Problem

#9022 gave run-time checks a switch that makes them miss in a test compile. The WasmGC instruction passes that specialize
records, receivers and prototype methods did not ask it. Most of them run only for a program with 128 or more names on
prototypes, such as a parser written with `Parser.prototype.name = function`, and no random program had that shape.

## Implementation Plan

1. Each pass asks `forcesMiss()` once per site, as the last condition before it replaces the original instructions. A forced
   miss leaves the site as it was, so no pass gets a second slow path, and a normal compile cannot change.
2. `tests/helpers/random-prototype-program.ts` writes random methods on a prototype of 132 names. The methods run on
   receivers that lose fields, gain accessors, are frozen, or are replaced by an heir. `prototypeProgram` joins the two
   generators of `forced-miss-programs.ts`; the large-run script and the CI test use it.

## The checks that ask

All in `src/backend/wasmgc/program/`:

| Check | File |
| --- | --- |
| a method of a known prototype | `guarded-prototype-methods.ts` |
| `this.field` by the layout of the receiver | `receiver-layout.ts` |
| `this.field = value` | `receiver-writes.ts` |
| two fields written, or one copied to another | `bound-groups.ts` |
| `this.field.leaf` | `nested-receiver-fields.ts` |
| a field used as a condition, two forms | `literal-field-tests.ts` |
| `new F(…)` for a small constructor | `record-construction.ts` |
| reads of a record, grouped and single | `compact-record-reads.ts` |
| the inlined read of a record | `compact-record-inline.ts` |
| writes to a record: existing, appended, in pairs | `compact-record-writes.ts`, `compact-record-appends.ts`, `compact-record-pair-writes.ts` |
| `array.push` and `array.pop` looked up on the prototype | `array-method-reads.ts` |

## Results

Measured on 2026-12-25 on the branch of #9022 (`ffaee99f2`), Node 22:

- **Normal output is unchanged:** all 805 proving programs and five programs with a large prototype compile to the same bytes
  before and after.
- **Large run:** 47 programs of six functions on standalone (seeds from 100, 3000 and 5000), 188 compiles, no wrong answer.
- **Planted bugs**, each run on three of these programs:

| Planted bug | Caught without forcing | Caught with forcing |
| --- | --- | --- |
| the shared read of a record returns the receiver on a miss | no | yes |
| the inlined read does the same | yes | yes |
| the shared write to a record does nothing on a miss | yes | yes |
| a grouped write forgets its first field | yes | yes |
| `this.field.leaf` ignores that the leaf became an accessor | yes | yes |
| a paired write to a record stores the first value twice | yes | no |

The first one is why the switch is worth having here: every site inlines its own copy of the check, so the shared one runs
only in a very large program.

## Not covered

The passes for text cursors, scope scans, module fields and inlined methods. They recognize the code of one parser, and
these random programs do not have its shape.
