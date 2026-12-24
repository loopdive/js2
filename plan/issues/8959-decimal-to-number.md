---
id: 8959
title: "Prepared IR path: a decimal text converts to the nearest number"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-temporal
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: string-to-number
goal: ir-full-coverage
sprint: current
related: [2654, 3518, 7697, 7771, 8908]
---

# #8959 — A decimal text converts to the nearest number

## Problem

`Number(String(x)) !== x` for 324 of 3,000 random doubles on the Prepared path, and for 1,323 of 6,220 generated texts
(random, halfway, long and extreme ones) both `Number` and `parseFloat` answer another number than node (measured
2026-12-24 on the head of #8950). The scanner rounds the mantissa, then multiplies by a power of ten that is rounded
itself. `Number(aBigInt)` goes through the same conversion, so it is wrong too. `JSON.parse` is right: it has an exact
conversion (`decimal-to-binary64.ts`), which takes 0.7 µs for 17 digits and 5.5 µs for `1e200`. Exponents of ten digits
also wrap: `1e4294967297` was 10.

## Implementation Plan

- `src/runtime/wasmgc/values/decimal-fast-binary64.ts` (new): the correctly rounded result in 64-bit arithmetic for
  nearly every decimal, and NaN where that arithmetic cannot tell. One operation where mantissa and power are exact
  (Clinger); otherwise two high multiplications with a table of 52 powers and a bound of the error (Loitsch).
- `src/backend/wasmgc/resources/native-decimal-binary64.ts` (new): the resources of that and of the exact conversion, one
  declared recipe. The scanner's pack owns it. `JSON.parse` uses it and loses its own copy.
- The scanners take their last step as a parameter (`DecimalScale`). The Prepared path passes `scaleCorrectlyRounded`:
  the fast conversion, and on NaN the exact one over the text. The legacy backend, which is frozen, keeps its table
  of 309 doubles (`scaleByPowerTable`).
- `string-number-grammar.ts` stops accumulating the exponent before it wraps.

Accepted when every generated text agrees with node, common texts take the time they took before, no related test262 file
is lost, and the recipe's order and shapes are checked by the resource tests.

Not here: the legacy backend's rounding; `Number(aBigInt)` through its text rather than its binary digits.

## Result

- All 6,220 generated texts agree with node for `Number` and `parseFloat` (1,323 were wrong), and the BigInt cases too.
  `tests/issue-8959-decimal-to-number.test.ts` keeps about 1,000 texts of the same kinds from a fixed sequence.
- Time per conversion, 100,000 per run of a compiled program in node, before and after: about 60 ns and 60 to 70 ns for 17
  digits, 50 and 50 ns for whole numbers and five digits, 50 and 120 ns for ten digits with `e200`. About one decimal in
  a hundred of the last kind needs the exact conversion, which takes 0.4 to 12 µs (halfway texts, subnormals at the
  slow end). That is the price of the right answer for those; no text is slower otherwise.
- `JSON.parse` still calls the exact conversion for every number, as before. Giving it the fast one is separate work.
- A program that converts nothing or little is not larger: 45,777 to 45,152 bytes for `console.log(1+1)`.
- 760 test262 files (`Number`, `parseFloat`, `parseInt`, `BigInt`, `JSON/parse`, `literals/numeric`): 730 pass, the same as
  in CI's run 51537882920 of the branch of #8908; none lost, none new.
- The legacy backend keeps its rounding, but not its bytes: it shares the scanner. `1e4294967297` is Infinity there too, and
  its loop of one division per unit of the exponent stops after 64, where the result no longer changes (it took 1.7 s).
- `Number("-")` and `Number("+")` trapped on both paths, before this change too: the test for `0x` read past the end.
- The recipe is part of the string plan's census (`native-string-values.ts`), and the resource tests of #3518 check its
  order, shapes and completion. Their row for the known precision error now requires the right number.
- `tests/issue-7354-r-provider-census.test.ts`: 9 tests failed before this change, because the optimizer folds the object and the
  literals of their programs. The programs now keep them; 115 of 115 pass.
- Two more Temporal files pass: `Duration/round/precision-exact-in-balance-time-duration.js` and
  `Duration/total/precision-exact-mathematical-values-5.js`.
- An independent review modelled the emitted instructions with BigInt (371,238 conversions, 233,044 of them next to a
  midpoint) and ran 1,814 texts: no wrong number. Fixed from it: the stall and the trap above, wrong speed figures here,
  the helpers `emit-idioms.ts` already had, and one long function. Kept: `multiplyHigh` beside the `umul128` of
  `number-ryu-bodies.ts`, which is inlined in the hot loop of number formatting and needs both halves; and the scratch
  locals of the legacy scale, which the shared scanner declares until that backend goes.
