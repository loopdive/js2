---
id: 8713
title: "Prepared path: Date.prototype.toISOString"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir, runtime
language_feature: date
goal: ir-full-coverage
related: [2164, 8154, 8297, 8363, 8621]
# 2026-12-23: the contract's own row in the one table of realm resources, beside `js.object.date-component`; its body is
# in `date-iso-body.ts`.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8713 — Prepared path: `Date.prototype.toISOString`

13 of the 17 files in `test/built-ins/Date/prototype/toISOString` do not pass on the Prepared path (full run of main
`e5731fa4c2`, 2026-12-22): a call is the run-time abort "call through a value of a built-in the realm cannot call".

## Implementation Plan

#8154 reads every component of a time value; the ordinary pipeline writes the text (#2164) with digit code of its own.

| module | change |
| --- | --- |
| `src/runtime/wasmgc/values/date-iso-body.ts` (new) | the one writer of the text, over seven i32 fields, and the realm's `js.object.date-iso-string` on it |
| `src/codegen/expressions/builtins.ts` | `__date_iso_string` keeps its decoding and calls the writer; its own digit code goes |
| `src/ir/program/dynamic-date.ts` | `toISOString`: the time value, its components through `js.object.date-component`, the text; an invalid time is the RangeError |
| `src/shared/contracts/date-components.ts` | the method joins the answered `Date.prototype` methods |

Acceptance: the 13 files pass, none is lost; one writer of the text; the ordinary pipeline's texts are unchanged.

## Result (2026-12-23, branch `claude/ir-date-iso-strings`)

| tree | `Date/prototype/toISOString`, 17 files | control `Date/prototype/getUTC*`, 64 files |
| --- | ---: | ---: |
| main `e5731fa4c2` (full IR run, 2026-12-22) | 4 | 64 |
| this branch (`prepared-census.mts --harness real`) | 17 | 64 |

`tests/issue-2164-iso.test.ts` keeps its texts; its row "toJSON returns null for an Invalid Date" fails without this
change too.

## Not done

`toJSON` and `JSON.stringify` of a Date need ToPrimitive of a Date (#8297) and follow once that has landed.
