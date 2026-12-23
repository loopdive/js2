---
id: 8686
title: "Prepared IR path: Error.prototype.stack, the accessor pair of the error-stack-accessor proposal"
status: in-progress
assignee: ttraenkler/session-m
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: errors
goal: spec-completeness
related: [5269, 7354, 8353, 8358]
---

# #8686 — `stack` of an error

## Problem

A read of `stack` where a value may be an error is refused by name (`V8_ERROR_KEYS`, #7354 G1), because the realm has no
such property and node has one.

Measured on main `fed4293349`, 2026-12-23: 36 test262 files use `stack` on errors and all 36 fail. 12 stop at this refusal,
`built-ins/Error/isError/fake-errors.js` (ES2026) among them. The other 35 are `built-ins/Error/prototype/stack/*`, which
test the accessor pair on `Error.prototype`; `instance-no-own-stack.js` requires that a new error has no own `stack`.
An own data property, as V8 once had, would therefore turn one file and rule out another. The old standalone path has the
accessor (#5269).

## Implementation Plan

The pair is two rows of the realm's catalog and two rungs, as `Error.isError` (#8353) is one.

- **Catalog** (`native-realm-catalog.ts`): `Error.prototype` gets the accessor `stack`, non-enumerable and configurable,
  with the rows `%get Error.prototype.stack%` and `%set Error.prototype.stack%`.
- **Held only where the program names `stack`** (`native-realm-requirements.ts`, the constant-key rule `Error.isError` uses).
  Every other program keeps its bytes. A program that lists the own keys of `Error.prototype` without naming `stack` does not
  see the key.
- **Getter** (new `src/ir/program/dynamic-error-stack.ts`): a TypeError for a non-object, `undefined` for an object
  without [[ErrorData]] (the test `Error.isError` uses; a proxy of an error is none), else the text.
- **Text**: the header line, `Name: message`, without frames, since the realm records none. It is what the realm's
  `Error.prototype.toString` algorithm answers at the read, so an error stores nothing at construction. The proposal leaves
  the text to the implementation. If a test shows that the read may not run user code, the text becomes the empty string.
- **Setter**: a TypeError for a non-object `this`, then for a value that is no string, then
  SetterThatIgnoresPrototypeProperties(`this`, `Error.prototype`, `"stack"`, v). One algorithm with the home
  object and key as parameters, because the accessors of `%IteratorPrototype%` (#8358) have the same setter and no body.
  Its steps are those of Reflect.getOwnPropertyDescriptor, defineProperty and set, which answer proxies.
- **Refusal**: `stack` leaves `V8_ERROR_KEYS`. `captureStackTrace`, `stackTraceLimit` and `prepareStackTrace` stay.

## Acceptance criteria

- `isError/fake-errors.js` passes. The number of the other 35 files that pass is measured and stated, and each one left
  is named with its reason (createRealm, BigInt, a proxy step the realm lacks).
- No test262 file that passes today stops passing; programs that do not name `stack` are byte-identical.
- Code quality: no second [[ErrorData]] test and no second setter algorithm; the refusal's special case for `stack` is gone.
