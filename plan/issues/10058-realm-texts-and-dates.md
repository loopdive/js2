---
id: 10058
title: "Prepared path: texts and Dates of another realm"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: realms
goal: spec-completeness
sprint: current
related: [8781, 9218, 8297, 8903, 9738]
---

# #10058 — texts and Dates of another realm

## Problem

Measured on main c81924d3a6 (2026-12-27) with the queue's runner; `other` is `$262.createRealm().global`.

1. `staging/sm/RegExp/constructor-regexp.js`: a text given to another realm's `eval` whose function writes a variable of
   the text runs in a `with` of the global object. Each name in it asks that object first, and a built-in the program does
   not read off it (`Object` in `Object.defineProperty(b, …)`) is not stored there, so the program stops.
2. The same file in its strict run is refused: that generated `with` counts as strict code of the Script, although the code
   of a text is sloppy (`preparedCodeStrictness` says so already).
3. `staging/sm/Date/defaultvalue.js`: `new other.Date(2010, 1, 1) + 5` is a Number. In a program that does not name
   `Symbol`, the default hint asks whether the object inherits *this* realm's Date.prototype. A wrong answer, no stop.

## Implementation Plan

- `realm/global-names-by-key.ts`, `namesOfOtherRealms`: the names in a `with` body are names another realm's global object
  may be asked for. Reuses `withBodyNames`.
- `compiler/early-errors/predicates.ts`, `isStrictMode`: the function of the texts is sloppy. Reuses `isRealmCode`.
- `objects/source-plain-objects.ts`, `methodValueSurvey`: a program that makes realms and holds Dates holds the Symbol
  family, so ToPrimitive looks @@toPrimitive up, which each realm's Date.prototype has. No second comparison of
  prototypes, and nothing changes for a program without realms.

**Acceptance criteria.** Correctness: both files pass in both modes; no other test262 file that makes a realm is lost. Code
quality: no new mechanism, each of the three asks what exists already.

## Result

2026-12-27. Both files pass, sloppy and strict (`tests/issue-10058-realm-texts-and-dates.test.ts`). Of the
284 test262 files that call `$262.createRealm`, with these two, 280 pass; the three `ShadowRealm` files and
`staging/sm/TypedArray/from_realms.js` fail on main too.

A review with fresh context found no wrong answer in a realistic program. It noted that `isRealmCode` goes by the name of
the function, `__js2wasm_realm_code`, which a program could write itself; `preparedCodeStrictness` relies on the same name.

Limits, as before: the text of another realm's function (`"" + other.eval("() => 1")`) stops a program that does not hold
that realm's `Function.prototype.toString`, and `var Map` of a Script beside a `with` of the other global object is refused.
