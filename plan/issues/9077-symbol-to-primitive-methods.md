---
id: 9077
title: "Prepared path: Date.prototype[Symbol.toPrimitive] and Symbol.prototype[Symbol.toPrimitive]"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7934, 8297, 8589]
---

# #9077 — The two built-in `@@toPrimitive` methods

## Problem

About 20 open ES2015 test262 files (CI run of `570228524`, 2026-12-24) read `Date.prototype[Symbol.toPrimitive]` or
`Symbol.prototype[Symbol.toPrimitive]`. The realm left both out, so every such read ends the program: "the realm does
not hold %Date.prototype%[Symbol.toPrimitive]".

## Implementation Plan

1. Catalog: the two methods join the values a realm holds only where the source reads their key by name
   (`SPELLED_SYMBOL_KEYED_VALUES`, as `Symbol.hasInstance` and `Symbol.unscopables`), instead of being listed only for
   queries of own keys (`realm-unlisted-members.ts`). `symbolMethodRow` writes the row of such a method, Function.prototype's too.
2. `src/ir/program/to-primitive-methods.ts` holds the algorithms. A Date's is OrdinaryToPrimitive under the hint's
   order, for which `conversionBuilders` gives out its existing steps without the `@@toPrimitive` lookup; a Symbol's is
   thisSymbolValue, which `valueOf` has already.

Acceptance: answers equal node's; no test262 file is lost; one implementation of OrdinaryToPrimitive.

## Result

Of 386 measured test262 files that name `toPrimitive`, `Date` conversions or symbol keys, 63 more pass than in CI's run of
`570228524` and none is lost (IR path, 2026-12-24; the figure includes what main gained since that run).

A Date whose method the program deletes, or hides behind an own `undefined`, now converts like any other object; before,
the first ended the program and the second answered as text.

Still a run-time abort, as before: `Date.prototype[Symbol.toPrimitive]` called on a proxy.
