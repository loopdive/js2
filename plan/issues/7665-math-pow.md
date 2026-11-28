---
id: 7665
title: "Math library slice 2: Math.pow and ** from V8's own pow algorithm"
status: in-progress
created: 2026-11-28
updated: 2026-11-28
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: l
es_edition: ES5
assignee: ttraenkler/claude
related: [7566, 7666, 7354]
---

# #7665 — `Math.pow` and `**` in the math library

## Problem

`Math.pow` and `**` share one self-hosted body, `Math_pow` in `src/stdlib/math.ts`: a special-value ladder,
square-and-multiply for integer exponents, and `exp(y * log(x))` otherwise. It is wrong on about half of
non-trivial inputs (`Math.pow(2, -1074)` is 0, `Math.pow(0.5, -2.5)` is good to 8 digits). 105 ES5 test262 files
call `Math.pow`, and line 35 of `harness/propertyHelper.js` (`Math.pow(2, 32) - 1`) is where about 900 ES5 tests
stop on the Prepared path. This is slice 2 of [#7566](7566-correct-math-library.md); the Prepared admission is
#7666.

Owner ruling on #7566's open question 1: the reference is V8's own `pow` (the fdlibm-derived body of
`src/base/ieee754.cc`, which node 22 runs on every platform). Where a newer node uses the platform's `pow`, the
rule is "same kind and at most 1 ulp".

## Implementation Plan

- **Module.** `src/stdlib/math/pow.ts`: one dialect source body `Math_pow` with V8's notices, exported as
  `MATH_POW` and placed in `MATH_LIBRARY` after `MATH_LOG`. `**`, `**=` and `Math.pow` already resolve to the
  function named `Math_pow`, so they share it without a change at the call sites.
- **Reused.** The three word helpers of slice 1 (`__f64_hi`, `__f64_lo`, `__f64_from_words`) for every word
  read, word write and "clear the low word"; the registry's `callees` for emission order; the accuracy test's
  compile-and-compare harness.
- **Deleted.** `POW_SOURCE` and its registry row in `src/stdlib/math.ts`; the `["math.exp", "math.log"]`
  dependency of the `math.pow` provider in `src/ir/runtime/manifest.ts`, which the new body no longer has.
- **Test.** `tests/math-library.test.ts` gains a pair set and a `pow` block for `Math.pow` and `**`:
  - exact agreement where every correct implementation agrees (special values of ES5 15.8.2.13, exactly
    representable results);
  - elsewhere the same kind as the running node and at most 1 ulp from it;
  - a wrong twin for each rule. Nothing is stored.
- **Code quality criterion.** One `pow` body in the tree; no second word-access helper; no file over 300
  lines; no budget grant; `tests/math-library.test.ts` keeps one compile helper and one comparison shape for
  unary members and pairs.

## Acceptance criteria

- `Object.is` agreement with node 22 on the whole pair set for `Math.pow` and `**` on standalone, and on one
  `wasi` and one `gc` program.
- Programs without `pow`/`**` are byte-identical on standalone, wasi, gc and linear.
- `built-ins/Math/**` 308/327 and `language/expressions/exponentiation/**` 41/44 on the ordinary standalone
  lane, before and after.
