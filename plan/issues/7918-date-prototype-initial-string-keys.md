---
id: 7918
title: "Date.prototype: initial string keys prove own misses on the Prepared path"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
feasibility: easy
reasoning_effort: low
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7739
depends_on: [7807]
---

# Date.prototype initial string keys

A read of a key that `%Date.prototype%` does not hold (`hasOwnProperty`,
`isPrototypeOf`, a descriptor field such as `value` when a Date is used as a
property descriptor) ended in the row's named abort
(`:builtins:unmodelled:%Date.prototype%`). Its catalog row already lists every
string own name (§21.4.4 and Annex B.2.3), so it can prove the miss and follow
the real [[Prototype]] link to %Object.prototype%, as #7807 does for
%RegExp.prototype%.

## Implementation Plan

- Module: `src/runtime/contracts/native-realm-catalog.ts`, `dateRows()` only.
- Reuse: main's `initialStringKeys` → `partialObjectShapes` mechanism (Math,
  RegExp.prototype). No new predicate, no kernel change.
- Change: `initialStringKeys` on the `%Date.prototype%` row, built from the
  same `time`, `other` and `legacy` lists the row's properties come from, so
  the two cannot drift.
- Quality criterion: one field on an existing row, same shape as the RegExp
  row; no duplicated name list.
- Out of scope: dropping `identityOnly` and member algorithms (#7915).

## Result

Local run on main `bfba777ce`, Prepared IR path, standalone, 160 ES5 test262
files that use Date: 32 → 54 passes, 22 fail → pass, 0 regressions. The newly
passing files are Object.create / defineProperties / defineProperty cases
that pass a Date as a descriptor, plus Boolean/Number prototype tests.

## Tests

- `tests/issue-7739-identity-only-named-abort.test.ts`: the row's key list
  equals Node's own names of Date.prototype (plus `toTemporalInstant`), and
  inherited Object methods agree with Node across Date.prototype.
