---
id: 9097
title: "IR path: localeCompare, Object.constructor, {} + function, a comma's boolean, new of a bound built-in"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: string-localecompare, bound-functions, addition
goal: ir-full-coverage
related: [8958, 9007, 9075]
origin: "ES5 files that still fail on the IR path, 2026-12-24"
# 2026-12-24: one catalog row, localeCompare, beside its siblings.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #9097 — IR path: single language cases that ES5 files need

## Problem

Five small gaps, each of which stops ES5 test262 files on the Prepared path, on main and with the open eval pieces:

- `"a".localeCompare("b")` has no algorithm.
- `Object.constructor` and `Error.constructor` are not `Function`.
- `{} + function () {}` is refused, because `+` has no form for an object and a closure.
- `f((0, a === b))` passes the comparison as a number, because the type of a comma expression was not its right side's.
- `new (Date.bind(null, 2000, 0))()` stops: a bound function constructs through its target only if that is the program's own.

## Implementation Plan

- `src/ir/program/dynamic-string-locale-compare.ts`: ToString of both sides, then the order of the Unicode root collation for
  ASCII and the unified ideographs. A character without a weight there, or a locale argument, aborts by name.
- `definitely-boolean-expression.ts`: a comma expression answers by its right side.
- `function-object-lowering.ts`: `additionTakesCarrier` boxes a closure beside a dynamic operand of `+`.
- `dynamic-construct.ts`, `dynamic-function-operations.ts`: `new` of a bound function uses the [[Construct]] of built-in targets that
  `Reflect.construct` has, through the same shared function. `source-plain-objects.ts` gives it the constructors that are values where the program uses `bind`.

Acceptance: each case agrees with Node on both backends; no second [[Construct]] of built-ins; no file that passed is lost.

## Result

- All five cases agree with Node on the WasmGC and the Linear backend (`tests/issue-9097-single-es5-cases.test.ts`).
- Size of a program that names `bind` and seven built-in constructors, on 2026-12-24 against main 26ca525146: 157,242 to
  156,589 bytes without a `new`, 186,200 to 189,757 with one `new P(1)`, 196,169 to 199,874 with 21.

### Left out

- `x += function () {}` is still refused.
- `Array.from.call(Array.bind(null), …)` and a bound constructor as a species.
- `localeCompare` of characters outside ASCII and the unified ideographs, and with a locale or options: a named abort.

### Review

A review with fresh context found no wrong answer. Fixed: the construction of a bound built-in was written at each
`new` (it now calls the shared function), the rule for `+` was in the comparisons' module, and the check for an absent
locale existed twice (`whereAbsent` in `string-operands.ts`).
