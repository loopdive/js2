---
id: 8055
title: "Prepared: `String.prototype.repeat`"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
# 2026-12-16: one realm-callable row (the table every realm string callable is bound in) and one name in the catalog's
# held String.prototype list; neither can live elsewhere.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# `.repeat` on the Prepared path

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` on standalone, in both the TS form and the JS form:
`string/concat-long`, `string/indexOf` and `string/includes` abort their `run` with
`ir/from-ast: method call .repeat(...) on string not in slice 4`.

## Implementation Plan

**Where the abort comes from.** On the Prepared path a call of a held String.prototype method on a string-typed or
dynamic receiver runs through the realm (`usesCarrierMethodCall` → `primitiveRealmMethodCall`, then
`dynamicPrototypeMethodCall` → `stringMethod`, `src/ir/program/string-method-algorithms.ts`). The set of methods the
realm holds is `NATIVE_STRING_PROTOTYPE_ALGORITHMS` (`src/runtime/contracts/native-realm-catalog.ts`). `repeat` was
not in it, so a typed receiver fell through to the ordinary `lowerStringMethodCall` (whose `stringMethodPlan` the
Prepared resolver does not answer) and aborted with `method call .repeat(...) on string not in slice 4`, and a dynamic
receiver had no callee at all.

`src/ir/string-method-surface.ts` is the ordinary pipeline's surface (the selector and the codegen-backed resolvers
read it); the Prepared path never asks it, so a row there would not change the Prepared result. The Prepared
String.prototype surface is `string-method-algorithms.ts`, so `repeat` goes there, as a sibling of `split` / `concat`.

**Target structure.**

- `native-realm-catalog.ts`: `repeat` joins `NATIVE_STRING_PROTOTYPE_ALGORITHMS` (the catalog already lists
  `repeat` with length 1 and its abstract operations).
- `src/ir/program/dynamic-string-repeat.ts` (new, sibling of `dynamic-string-split.ts` / `dynamic-string-concat.ts`):
  the §22.1.3.18 algorithm row. ToString(this) (`b.stringOf`), ToNumber(count) (`b.toNumber`), then
  ToIntegerOrInfinity as `f64.trunc` (NaN passes both tests and narrows to 0); a negative or `+∞` count is the realm
  RangeError (`rangeErrorOf`, the same contract BigInt uses), as is a result longer than `NATIVE_STRING_MAX_LENGTH`
  (the limit the legacy and IR repeat providers already use, #7442). RequireObjectCoercible is the shared
  `stringMethod` wrapper's.
- `string-method-algorithms.ts`: one row, `repeat: { algorithm: repeat }`.
- One realm callable `js.object.string-repeat (externref, i32) -> externref`: declared in
  `ordinary-object-callables.ts`, listed in the runtime manifest, bound in `native-source-objects.ts` like
  `string-trim` / `string-substring`. Its body `src/runtime/wasmgc/values/string-repeat-body.ts` builds one flat string
  (one copy, then doubling `array.copy` of the written prefix), reusing `flatStringParams` / `castFlatReads`. All
  validation stays in the IR row, so the body only builds.

**Reuse / no duplicate.** The legacy `__str_repeat` kernel and the IR `string.repeat` provider live in the codegen
context (`ctx.nativeStrHelpers`), which the Prepared backend's resource model does not reach, and their RangeError is
not the realm's. The realm body is the Prepared backend's only repeat. The validation reuses `rangeErrorOf`,
`NATIVE_STRING_MAX_LENGTH`, `stringLength` and the shared `stringMethod` wrapper.

**Linear.** The linear Prepared backend does not bind realm string callables today (its probe is 0/24 before and
after, unchanged rows), so it is untouched.

**Acceptance.** The three benchmarks no longer stop at `.repeat`; test262 `built-ins/String/prototype/repeat` on the
IR path (standalone) does not regress; the regression test agrees with node. Code quality: one row and one algorithm
file next to its siblings, one realm callable declared like its siblings, no second validation in the body.

## Result

Regression test: `tests/issue-8055-prepared-string-repeat.test.ts` (3 programs checked against node: counts incl.
fractional / NaN / absent / numeric string / empty receiver / typed receiver, RangeError for negative and infinite
counts and an over-long result, conversion order, TypeError for an undefined / null receiver). Fails on base (3/3),
passes on the branch.

test262 `built-ins/String/prototype/repeat`, IR path, standalone, 16 files, local run 2026-12-16 on `8705b0ba`:
base 1/16 pass (9 fail, 3 compile_error, 3 compile_timeout), branch 16/16 pass.

Suite probe (`benchmarks/suites`, JS form, standalone), base `8705b0ba` vs branch: 3/24 → 3/24. The `.repeat` abort is
gone from all three; the new first aborts:

| benchmark | before | after |
| --- | --- | --- |
| string/concat-long | `.repeat(...) on string not in slice 4` | `a dynamic value flows into number without a conversion (ReturnStatement)` (#8049) |
| string/indexOf | same | `assignment to "sum" (f64) got dynamic` (#8049) |
| string/includes | same | `js.closure.call:2 in a program that creates no function value` (#8056) |

Linear probe: string rows unchanged (0/24 before and after).
