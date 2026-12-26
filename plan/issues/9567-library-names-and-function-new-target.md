---
id: 9567
title: "Prepared path: isNaN as a value beside the Intl library, and Reflect.construct with Function as newTarget"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
related: [8213, 8873, 9007, 9264]
---

# Library names are not the program's, and objects made for `Function`

## Problem

Found behind the last five ES2015 files of part 2 (`is-a-constructor.js` of `Function` and its generator and async
siblings, `harness/wellKnownIntrinsicObjects.js`). Two causes, both a run-time abort:

1. `var f = isNaN; new Intl.NumberFormat("en");` stops at the read of `isNaN`. The Intl library declares
   `var { isNaN } = Number;` at the top of its module, and `detachedGlobalFunctions` took that for a declaration of the
   program, so the global object did not store the function.
2. `Reflect.construct(function () {}, [], Function)` stops with "new with a 'prototype' that is a function". The object's
   prototype is `Function.prototype`, which only the proxy carrier links (#9007), and nothing asked for that carrier.

## Implementation Plan

- `src/ir/realm/global-function-values.ts`: the declared names come from scripts only. No property holds a module's own
  names, be it a realm library or a module of the program (`export {}; var isNaN = …; globalThis.isNaN`).
- `src/ir/objects/function-prototypes.ts`: the survey also answers yes where the program reads `Function` as a value (by its name or
  off the global object) and
  has a `Reflect.construct` whose newTarget may be a built-in. `new-target-survey.ts` recognizes `Reflect.construct`
  already; its helper answers all arguments now and serves both.
- Quality: no second recognizer of `Reflect.construct`, no new walk over the sources.

## Result

`built-ins/Function/is-a-constructor.js` passes. The other four files give the right answer where memory allows
(`wellKnownIntrinsicObjects.js`: 66 s), but not in the test worker (512 MB, 40 s): their harness file names every member
of Intl, so the whole library joins. That needs a library that is compiled once (#9188).

The emitted bytes of the 805 programs of `scripts/prepared-byte-identity.mts` are unchanged. A program that reads
`Function` as a value and has a `Reflect.construct` with an unknown newTarget (`new.target`) now carries the proxy family,
about 100 KB before optimization, since that newTarget may be `Function`.

## Limits

These still abort by name: `Reflect` or `construct` under another name (`var { construct } = Reflect`,
`globalThis.Reflect.construct`), a spread argument list, a newTarget that is only reached as `f.constructor`, and
`Reflect.construct` of a built-in target (`Object`, `Map`) with `Function` as the newTarget.
