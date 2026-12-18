---
id: 8154
title: "Prepared IR path: Date.prototype component getters, Annex B getYear/setYear, the frozen native clock, Date.parse as a value"
status: done
assignee: ttraenkler/date
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: current
related: [7909, 8062, 7350, 8138]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  # 2026-12-18 (#8154): +16 lines (vs main 8fabe1580): the `js.object.date-component` row beside its sibling
  # `js.object.date-utc` row (same shape: an own civil helper and one body builder) and its imports. The body itself
  # lives in its own module (`date-component-body.ts`); splitting the resource table by family is outside this issue.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8154): +5 lines: the `parse` key of %Date%'s identity row, its appended selector and the native
  # Date.prototype members. The rows belong beside the Date family's rows; splitting the catalog is #7976.
---

# #8154 — Date fields, setYear, clock and Date.parse on the Prepared path

## Problem

ES5 census (`.tmp/es5/all.jsonl`, main da995e6f, 2026-12-18) and a re-run of the family on main 8fabe1580: 35 ES5
files fail on Date. Buckets on 8fabe1580:

| bucket | files |
| --- | --- |
| `d.getYear()` / `setYear` / getters: "call through a value of a built-in the realm cannot call" | 13 |
| `new Date()` / `Date.now()`: "Date clock and call forms are unavailable" | 7 |
| `%Date.prototype%` / `%Date%` unmodelled (for-in over Date.prototype, delete on %Date%) | 9 |
| `Date.parse` not reachable (value read) | 3 |
| string / ToPrimitive construction (`new Date("10/31/2010 08:00")`, `new Date({})`) | 4 |
| other (`Date.bind`, postfix update, `Date()` string) | 3 |

## Implementation Plan

Measured yield (family list `.tmp/family.txt`, 35 files, base 8fabe1580): see Result.

- **Component getters and setYear** (`src/ir/program/dynamic-date.ts`): one realm callable
  `js.object.date-component(time, component)` (`src/runtime/wasmgc/values/date-component-body.ts`) answers every
  field of a time value; local time is UTC, as for every native Date. The getters (`DATE_COMPONENT_GETTERS`,
  `src/shared/contracts/date-components.ts`) are one parameterised arm; `getYear` subtracts 1900. `setYear` reads the
  time value before ToNumber, then reuses `js.object.date-utc` (whose year mapping is MakeFullYear's 0-99 rule) with
  the time's fields, or Date.UTC's defaults for an invalid time (+0), then `js.object.set-date-time`.
  ThisTimeValue is one helper `thisTimeValue` shared with the existing `getTime` / `valueOf` / `setTime` arm.
- **Reuse, no second Date implementation:** the civil-from-days body and the packed-year/month-day decode move from
  `src/codegen/expressions/builtins.ts` into `src/runtime/wasmgc/values/date-calendar-bodies.ts`; the legacy helper
  and the Prepared runtime build the same body (legacy output unchanged: same instructions, same locals).
- **Clock:** a native program holds no clock capability (#8062), so its time is frozen at the epoch, the same policy
  as the standalone async clock (`async.native.clock-zero`): `new Date()` creates time +0, `Date.now()` answers +0.
  `Date()` (call form) stays an abort, renamed to what it lacks (`Date.prototype.toString`).
- **Date.parse as a value:** `parse` joins %Date%'s identity row and its selector is appended (no earlier selector
  moves); its call stays the realm's named abort.
- **Gating:** the new rungs exist only where the program holds the Date family; the method names are gated by family
  (`FAMILY_PROTOTYPE_METHODS`), so no program without Date changes.
- **Quality acceptance:** no copy of an existing Date algorithm; one arm per method group, in the shape of the
  sibling `dateTimeMethod`; byte identity of the Prepared proving programs that do not use Date.

## Result

See the lane report (branch `claude/es5-ir-date-realm`): family 35 files on 8fabe1580, base 0 pass → branch 19
pass. Remaining gaps: for-in / delete over the identity-only %Date.prototype% / %Date% (needs @@toPrimitive modelled
and the prototype's methods held whole), Date string parsing (`new Date(string)`, `new Date({})`, `Date.parse`),
`Date()` / `Date.prototype.toString` formatting, `Date.bind`, and a clock capability (#8062).
