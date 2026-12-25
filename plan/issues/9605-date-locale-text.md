---
id: 9605
title: "Date.prototype.toLocaleString and its two parts have no text on the Prepared path"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: Date
goal: ir-full-coverage
related: [8884, 9333, 9406]
---

# Date.prototype.toLocaleString and its two parts have no text on the Prepared path

## Problem

`console.log(new Date().toLocaleString())` does not compile on the Prepared path ("js.closure.call:0 in a program that creates no function
value has no Prepared intrinsic"), and in a larger program the call stops at run time. The realm lists `toLocaleString`, `toLocaleDateString`
and `toLocaleTimeString` as functions without an algorithm.

## Implementation Plan

- `src/stdlib/date/text.ts`: `Date_localeText`, beside `Date_partText`, writes the text of en-US in UTC: `1/2/1970, 3:04:05 PM`. That is what
  Node answers without arguments. Another language and options are the matter of the Intl library (#9333).
- `src/shared/contracts/date-components.ts`: the three methods are a list by position, like `DATE_PART_TEXTS`.
- `src/ir/program/dynamic-date.ts`: an arm beside that of `toDateString`.
- Known limit: the methods ignore a locale and options, as `Number.prototype.toLocaleString` does. With #9594 a call that names one gets the
  methods of the Intl library instead.

A contract of its own, not three more positions of `js.object.date-part-text`: a program with `toUTCString` stays as it is, byte for byte.

## Acceptance criteria

- The texts agree with Node's over the whole range of a Date, for an invalid one, and through a value (`tests/issue-9605-date-locale-text.test.ts`).
- `test/intl402/Date/prototype/this-value-non-date.js` and `this-value-invalid-date.js` of test262 pass.
