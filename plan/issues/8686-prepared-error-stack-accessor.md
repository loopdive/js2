---
id: 8686
title: "Prepared IR path: Error.prototype.stack, the accessor pair of the error-stack-accessor proposal"
status: done
assignee: ttraenkler/session-m
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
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

- **Catalog** (`realm-error-stack.ts`): where the realm holds its functions, `Error.prototype` gets the accessor `stack`, non-enumerable and configurable,
  with the rows `%get Error.prototype.stack%` and `%set Error.prototype.stack%`.
- **Held only where the program names `stack` and holds the Error family** (`methodValueSurvey`, `source-plain-objects.ts`):
  the realm holds the pair where the built-in caller has its rungs, by one rule. A program that lists the own keys of
  `Error.prototype` without naming `stack` does not see the key, nor does a query by a key the source does not spell;
  a read or a write by such a key ends at the named abort.
- **Getter** (new `src/ir/program/dynamic-error-stack.ts`): a TypeError for a non-object, `undefined` for an object
  without [[ErrorData]] (the test `Error.isError` uses; a proxy of an error is none), else the text.
- **Text**: the header line, `Name: message`, without frames, since the realm records none. It is what the realm's
  `Error.prototype.toString` algorithm answers at the read, so an error stores nothing at construction. The proposal leaves
  the text to the implementation. The text follows later changes of `name` and `message`. It has no frames. Both differ
  from V8.
- **Setter**: a TypeError for a non-object `this`, then for a value that is no string, then
  SetterThatIgnoresPrototypeProperties(`this`, `Error.prototype`, `"stack"`, v). One algorithm with the home
  object and key as parameters, because the accessors of `%IteratorPrototype%` (#8358) have the same setter and no body.
  Its steps are those of Reflect.getOwnPropertyDescriptor, defineProperty and set, which answer proxies.
- **Refusal**: `stack` leaves `V8_ERROR_KEYS`. `captureStackTrace`, `stackTraceLimit` and `prepareStackTrace` stay.

## Acceptance criteria

- `isError/fake-errors.js` passes. The number of the other 35 files that pass is measured and stated, and each one left
  is named with its reason (createRealm, BigInt, a proxy step the realm lacks).
- No test262 file that passes today stops passing; programs that do not name `stack` are byte-identical, except that
  RegExp programs shrink (Result, "Bytes").
- Code quality: no second [[ErrorData]] test and no second setter algorithm; the refusal's special case for `stack` is gone.

## Result

Census with `scripts/ir-census/prepared-census.mts --harness real`, 2026-12-23, base `fed4293349`, head this change:

| Files | Base passes | Head passes | Lost |
|---|---|---|---|
| the 36 files that use `stack` on errors | 0 | 16 | 0 |
| those and the ES2026 files outside Temporal, 345 together | 163 | 179 | 0 |
| 182 other test262 files that contain the word `stack` | 14 | 14 | 0 |

The 20 `stack` files left:

- 14 construct each native error through a value (`new Ctor("msg")` over an array of constructors), which the realm's
  built-in caller aborts.
- `getter-cross-realm`, `setter-cross-realm`: `$262.createRealm`.
- `getter-foreign-new-target`: `Reflect.construct` of a built-in; `getter-subclass`: `super()` of a built-in constructor
  that no class names as its heritage.
- `setter-receiver-is-proxy`: `'get' in passedDesc` on a descriptor object, where `Object.prototype` is not fully held.
- `setter-non-string-value`: a BigInt operand.

On the merge with main `e28ee648be` 182 of the 345 pass; the three more are `JSON.parse` files that PR 8606 turned.

What the plan did not say:

- **A promise's reason may be an error.** A program that names `stack` and holds promises now holds the Error family.
  Before, `stack` of a reason read `undefined` in a program with neither a `catch` nor an Error constructor.

- **The catalog's row of `Error.prototype` leaves the property out**, and a realm that holds the pair adds it
  (`withErrorStack`, `src/runtime/contracts/realm-error-stack.ts`). As a key of the row it counted in every program: `"stack" in {}` and the own keys of
  `Error.prototype` then aborted.
- **The realm's own [[Get]] and [[Set]] reach the pair through the program's dispatcher.** An accessor function's kernel
  entry was an `unreachable` for each algorithm that only the program can run. The entries in `PROGRAM_ACCESSOR_HALVES`
  now call the dispatcher with their own function object, so `e.stack` and `get.call(e)` run the same rung. The accessors
  of `%IteratorPrototype%` need one line each there.
- **What was simplified.** `refersWithin` answers for an accessor as for a data property, so `unheldKeysOf` no longer
  repeats that test. `accessorFunction` builds the row of an accessor's function at the eleven places that each wrote it
  out; every earlier catalog row is unchanged.
- **Bytes.** Of the 805 proving programs 804 are identical. The other (`function k() { return /a/; } k();`) is 832 bytes
  smaller: it no longer stores the names of RegExp accessors whose functions its realm does not hold. Programs with other
  RegExp literals shrink likewise.
- **An error whose `message` is a Symbol**: `e.stack` ends at the abort that `String(e)` ends at. That gap is older.
