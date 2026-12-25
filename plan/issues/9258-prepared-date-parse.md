---
id: 9258
title: "Prepared IR path: a call of Date.parse"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8154, 8297, 8903]
assignee: "ttraenkler/npm-corpus"
---

# `Date.parse(text)` was refused, or ended the program

Measured on main (360a414d6, 2026-12-25): `console.log(String(Date.parse("2020-01-01T00:00:00Z")))` did not compile ("a
dynamic operation js.closure.call:1 in a program that creates no function value"), and in a program with functions the
call ended by name, while `new Date(text)` worked.

## Implementation Plan

- `src/ir/program/dynamic-date.ts`: `dateParse` is ToString of the argument and the body `js.object.date-parse`, which the
  constructor already calls.
- It is answered beside `Date.now` and `Date.UTC` in `dynamic-prototype-methods.ts`, and its name joins the Date family's in
  `builtin-prototype-keys.ts`, so the source walk holds it. `JSON.parse` has the same name: a program needs Date or JSON.
- `src/shared/contracts/date-parse.ts` (new, beside `date-now.ts` and `date-utc.ts`) holds the name and the one list of
  Date's converting statics, which the catalog, the walk and the static call read.

- `src/runtime/wasmgc/values/date-parse-body.ts` read exactly three digits of a second's fraction. It now reads one to
  three and drops more, as V8 does: other languages write microseconds.

**Cost** (before optimization): a program that holds Date and reads any member `parse`, `JSON.parse` too, holds the parser:
about 8.5 KB more than before, unless it constructs a Date from a value that may be a string. The walk knows names, not
which object a method is read from.

**Still open:** V8's legacy formats, such as `"5"` or a leading space, answer NaN, for `new Date(text)` too.
`globalThis.Date.parse(…)` as a program's only call is refused, as `globalThis.Date.UTC(…)` is. `Date.prototype.toJSON`
is part of #8903.

Acceptance: `tests/issue-9258-date-parse.test.ts` agrees with Node. Code quality: no second parser; one list replaces two.
