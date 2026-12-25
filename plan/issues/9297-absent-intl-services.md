---
id: 9297
title: "Prepared path: an Intl service the realm does not hold is absent"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
es_edition: ES2016
goal: ir-full-coverage
sprint: current
related: [8136, 8843, 9278, 9279, 9289]
---

# #9297 — `Intl.Segmenter` ends the program

## Problem

The realm's `Intl` holds Collator, NumberFormat and DateTimeFormat. Any other key of the current ECMA-402 ended the
program at run time: `typeof Intl.PluralRules`, `"formatToParts" in Intl.NumberFormat.prototype`, and every listing of
`Intl`'s own keys. So a program could not ask whether a service exists.
`built-ins/Function/prototype/toString/built-in-function-object.js` (ES2016) walks the harness's list of intrinsics, asks
for each `Intl` service and skips the ones that are missing.

The Intl library (#8843) already leaves out the services it has no answer for.

## Implementation Plan

- `src/shared/contracts/intl-services.ts`: drop the lists of keys that the realm does not model.
- `src/runtime/contracts/native-realm-catalog.ts`, `intlRows`: the rows list all their own keys, without the marks for
  a partly known object.
- `src/runtime/contracts/realm-unlisted-members.ts`: the Intl rows count as complete, so `getOwnPropertyNames` works.
- Constructing or calling a service still ends the program with its named reason.

## Acceptance criteria

- A key the realm does not hold is `undefined`, not `in` its object, and not among its names.
- `tests/issue-8136-prepared-intl-namespace.test.ts` covers it.
- The 805 comparison programs keep their bytes.

## Result

The test262 file passes together with #9278, #9279 and #9289. Those are on other branches, so it was measured here
with the change of #9278 added and the harness's `new Function` calls replaced by direct reads.
