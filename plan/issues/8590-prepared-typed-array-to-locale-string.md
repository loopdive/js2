---
id: 8590
title: "Prepared IR path: %TypedArray%.prototype.toLocaleString, and Number.prototype.toLocaleString through a value"
status: done
assignee: ttraenkler/claude
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8070, 8142, 7354]
---

# #8590 — %TypedArray%.prototype.toLocaleString on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) `%TypedArray%.prototype.toLocaleString`
was a validated method without an algorithm: after ValidateTypedArray every call was the run-time abort
"%TypedArray%.prototype.toLocaleString on a TypedArray" (`dynamic-typed-array-methods.ts`). A Number's
`Number.prototype.toLocaleString` called through a value (`function f(v) { return v.toLocaleString(); }`) aborted with
"call through a value of a built-in the realm cannot call", because the Number wrapper rungs held only `toFixed` and
`toPrecision`.

Census on main 0c28e608c (2026-12-22, `scripts/ir-census/prepared-census.mts --harness real`) of the 56 files under
`{built-ins,intl402}/{Array,TypedArray,TypedArrayConstructors}/prototype/toLocaleString`: 18 pass; of the 26 ES2015
files, 13 pass. 12 of the 13 ES2015 failures are the abort above, `return-result.js` is the through-a-value call.

## Implementation Plan

Spec: §23.2.3.31 %TypedArray%.prototype.toLocaleString is Array.prototype.toLocaleString (§23.1.3.32) with
ValidateTypedArray for ToObject and [[ArrayLength]] for LengthOfArrayLike; each non-nullish element is
Invoke(element, "toLocaleString") (GetV on its Number wrapper, so a replaced `Number.prototype.toLocaleString` is
observed), joined with ",".

- `src/ir/program/dynamic-array-join.ts`: the toLocaleString join becomes `elementsToLocaleString(elementsOf)`, the
  same `ElementsOf` parameterisation `arrayJoin` already has. Array.prototype's (direct and shared-helper) is
  `elementsToLocaleString(arrayLikeElements)`; the per-element Invoke moves out of the closure into
  `elementToLocaleString`. No loop is copied.
- `src/ir/program/dynamic-typed-array-methods.ts`: one `ALGORITHMS` row,
  `["toLocaleString", elementsToLocaleString(typedArrayElements)]`, beside `join`.
- `src/ir/objects/source-plain-objects.ts` (`reserveArrayWrappers`): a program holding the TypedArray family that
  names `toLocaleString` holds the Number wrapper, as the Array case reserves the wrappers.
- `src/ir/program/dynamic-prototype-methods.ts`: the Number wrapper rungs also hold `toLocaleString` (the existing
  `numberDecimalFormat` already answers it with the locale-independent decimal text). The held toLocaleString rungs
  (Number's, Object's) become `localeStringRungs`, which the element Invoke tests in place instead of repeating them.

Code-quality criterion: no second join loop or second element Invoke; the TypedArray method is one data row in the
same shape as its siblings.

Acceptance: the 12 aborting ES2015 files and `return-result.js` pass; ES5 1,200-file sample has 0 pass→not-pass;
`tests/issue-8590-typed-array-to-locale-string.test.ts` agrees with Node.

## Result

Census (same 56 files, branch vs main 0c28e608c): 18 → 31 pass; ES2015 subset 13 → 26 (all of it).

Still failing, out of scope:
- BigInt TypedArrays (13 files + `bigint-inherited.js`): BigInt literals / BigInt64Array, ES2020.
- resizable buffers (`resizable-buffer.js`, `user-provided-tolocalestring-{grow,shrink}.js`,
  `return-abrupt-from-this-out-of-bounds.js`): ES2024, and `Function(…)` / closure-cell refusals.
- `Array/prototype/toLocaleString/invoke-element-tolocalestring.js` (both copies): a spread call through a value.
- `intl402/Array/.../calls-toLocaleString-number-elements.js`: a direct `n.toLocaleString(…)` on an f64 is refused at
  compile time ("not in slice 4").

The answer is locale-independent: standalone has no Intl, so `Number.prototype.toLocaleString` is ToString
(§21.1.3.4 without ECMA-402, as #2160 decided for the direct call): `new Float64Array([1234.5]).toLocaleString()` is
`"1234.5"`, where Node answers `"1,234.5"`. Array.prototype.toLocaleString already answered so on main.

A call through a value runs only where the program holds the Number wrapper, which the Array or TypedArray family
reserves for `toLocaleString` (`reserveArrayWrappers`). A program with neither (`f = v => v.toLocaleString(); f(1)`)
still ends at the honest run-time abort "member read 'toLocaleString' of a number needs Number.prototype's
properties", as on main.

Adversarial review (fresh context, READY, minors): the Number and Object toLocaleString identity tests of the element
Invoke were written a second time beside their rungs; both now come from `localeStringRungs`
(`dynamic-prototype-methods.ts`), which `heldBuiltinRungs` spreads and the element Invoke tests in place.

Test: `tests/issue-8590-typed-array-to-locale-string.test.ts` (the last case asserts the decimal answer for values
≥ 1000 directly).
