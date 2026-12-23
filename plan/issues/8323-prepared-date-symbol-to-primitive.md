---
id: 8323
title: "Prepared IR path: Date.prototype[@@toPrimitive], so a Date converts in a program that names Symbol"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: Backlog
related: [8297, 7934]
---

# #8323 — Date.prototype[@@toPrimitive] on the Prepared path

## Problem

#8297 gives a Date its default-hint String conversion, told by the Date brand inside OrdinaryToPrimitive. A program
that admits Symbol first runs GetMethod(value, @@toPrimitive) (§7.1.1 step 2, `exoticToPrimitive`), and for a Date
that lookup reaches `%Date.prototype%`, which the realm lookup does not model. So once a program names Symbol, every
`+`, `==` or `String()` of a Date traps at run time
(`unreachable` at `native-realm builtins:unmodelled:%Date.prototype%`).

Observed by the fresh-context review of PR #8379 (2026-12-21, a Symbol-admitting probe with `new Date(7) + 1`; Node
prints `Thu Jan 01 1970 …1`). Not yet measured on test262: ES2015 files that name Symbol and convert a Date are the
likely population.

A second gap of the same root: an object that only inherits from Date.prototype (no Date brand) converts in the
numeric order, while the spec's Date.prototype[@@toPrimitive] would answer the default hint as String for it too.

## Implementation Plan

To be written before code, with a yield measured on current main: model Date.prototype[@@toPrimitive] (§21.4.4.45) as
a realm method in the Date family (`dynamic-date.ts`, beside `dateMethodAnswer`) that runs OrdinaryToPrimitive with
`string` for the hints `string` and `default`, `number` for `number`, and a TypeError for any other hint; register it
where Symbol.prototype[@@toPrimitive] is (#7934), so `exoticToPrimitive` finds it, and drop the brand test in
`ordinary-to-primitive.ts` if the method subsumes it. Code-quality criterion: one Date conversion path, no second hint
table.
