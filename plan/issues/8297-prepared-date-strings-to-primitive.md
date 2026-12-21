---
id: 8297
title: "Prepared IR path: Date's strings — Date(), Date.prototype.toString, ToPrimitive of a Date, new Date(string | object)"
status: in-progress
assignee: ttraenkler/claude-es5
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: current
related: [8154, 7909, 8062]
---

# #8297 — Date's strings on the Prepared path

## Problem

On the Prepared standalone path every Date value that meets a string aborts at run time
(`unreachable in __js_value_unsupported_at`): `Date()` (call form), ToPrimitive of a Date (`date + date`,
`'x' + date`, `String(date)`, `+date`), and `new Date(v)` of a string or a non-Date object. The realm has no
Date formatter and no Date parser, although the legacy compiler has both in pure Wasm
(`__date_format_string`, `__date_parse`).

Measured on main 702ed062d0 (2026-12-21), scoped IR run (`TEST262_COMPILER_PATH=ir`, standalone, quickjs eval
engine), the 10 ES5 files of the census cluster C-date: **0 / 10 pass**.

| file | abort reason |
| --- | --- |
| `built-ins/Date/S15.9.2.1_A1.js`, `_A2.js` | Date called as a function needs Date.prototype.toString |
| `annexB/.../getYear/nan.js`, `setYear/this-time-nan.js` (`new Date({})`) | Date construction needs string parsing or ToPrimitive |
| `built-ins/Object/defineProperty/15.2.3.6-4-413/415/589/591.js` (`new Date("10/31/2010 08:00")`) | same |
| `language/expressions/addition/S11.6.1_A2.2_T2.js`, `harness/assertRelativeDateMs.js` | ToPrimitive of a Date: Date.prototype's conversions, which the realm lacks |

## Implementation Plan

Target structure (standalone only; no host import; the JS-host lane's output stays byte-identical):

1. **One Date formatter and one Date parser, shared by both compilers.** The bodies of the legacy
   `__date_format_string` (`src/codegen/expressions/builtins.ts`, one 450-line function) and `__date_parse`
   (`src/codegen/date-parse-native.ts`, one 970-line function) move into the shared native runtime as pure builders:
   `src/runtime/wasmgc/values/date-format-body.ts` (`buildDateFormatString(layout, civilFromDays)`) and
   `src/runtime/wasmgc/values/date-parse-body.ts` (`buildDateParse(layout, flatten, daysFromCivil)`), split by concern
   (writers, fields, per-format arms; scanner primitives, ISO arm, RFC 2822 / toString arm, validation, compose) into
   functions far below the 300-line ceiling. The legacy helpers keep only their registration and call the builders;
   their output is unchanged (same instructions, same locals), checked by compiling Date programs before and after.
   Duplicates removed on the way: the parse prelude is `flattenStringParam` (`string-flatten-bodies.ts`); the
   twelve-deep month-name chain, the year writer's digit loop and the abbreviation writer's character loop become the
   writers they copy; the three legacy copies of `DATE_FORMAT_MODE_TO_STRING = 2` import the shared constant.
2. **Two realm callables** beside the Date rows, declared in `ordinary-object-callables.ts` and listed in the
   manifest and in the Date family's contracts:
   `js.object.date-to-string(time) -> string` (ToDateString, §21.4.4.41.4: "Invalid Date" for NaN, else the
   toString format; local time is UTC, as for every native Date) and `js.object.date-parse(string) -> time`
   (§21.4.3.2; NaN where the string is not recognised). Their calendar helpers are the rows' existing own helpers
   (`civil-from-days`, `days-from-civil`): an own helper object listed by several rows is reserved once, and an own
   helper may call the row's earlier own helpers (the formatter calls civil-from-days). `native-source-objects.ts` is
   at its size budget, so the seven Date rows and their helpers move to their own row module,
   `native-realm-dates.ts` (`DATE_ROWS`, spread into the table like the collection, generator and promise rows).
   Its keys are typed by one list, `DATE_CONTRACTS` (`date-components.ts`), which the Date family's requirements also
   use instead of their own copy of the seven names.
3. **IR (`src/ir/program/dynamic-date.ts`):** `Date()` answers ToDateString of the frozen clock (+0, #8062);
   `new Date(v)` copies a Date's time value, else takes ToPrimitive(v) (no hint, the conversions' `primitiveOf`, now
   given to the static builders) and parses a String or ToNumbers any other primitive. Date.prototype's `toString`
   and `valueOf` join `conversionMethods` (`dynamic-builtin-methods.ts`) as one arm in the shape of the BigInt and
   Symbol arms, so OrdinaryToPrimitive, a method call and the built-in caller share it; the time-value rung group no
   longer lists `valueOf` (no duplicate rung). ThisTimeValue stays the one brand check (`thisTimeValue`, which is
   the shared `requireBrand` of `dynamic-builtin-methods.ts`).
4. **ToPrimitive (`ordinary-to-primitive.ts`):** a Date's default hint is String (ES5 §8.12.8 [[DefaultValue]],
   Date.prototype[@@toPrimitive] §21.4.4.45): the Date test now picks the method order instead of aborting; the
   `unsupported` builder and its reason go. `primitiveOf` takes the hint: `+` and loose equality ask for default,
   the relational operators for number (IsLessThan), so a Date adds as its string and orders by its time value.
5. **Realm:** `Date.prototype.toString` is native and pinned with the Date family (implicit conversions read it).

Reused: `thisTimeValue`, `identityTest`, `conversionMethods`, `primitiveOf`, `splitKinds`, `branded`,
`flattenStringParam`, `buildDateCivilFromDays`, `buildDateDaysFromCivil`, the kernel operands' `text` (a realm string
literal).

Acceptance:

- Correctness: the 10 files pass; their test262 directories (ES5 and ES2015 files of `built-ins/Date`,
  `annexB/built-ins/Date`, `built-ins/Object/defineProperty`, `harness`, `language/expressions/addition`, 1413 files)
  lose no pass; Node (TZ=UTC) agreement tests for the new paths; JS-host (gc) output byte-identical.
- Code quality: no second Date algorithm (one formatter, one parser, one ThisTimeValue); every new or moved function
  under 300 lines; the Date conversion arm in the same shape as its sibling family arms; no dead parameter or
  unreachable branch; no new abort reason.
