---
id: 11095
title: "parseInt and Number of a 0x text round at every digit past 2^53"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: runtime
goal: npm-library-support
sprint: Backlog
related: [2654, 8959, 11039]
---

# #11095 — an integer text is rounded once

## Problem

```js
parseInt("1000000000000081", 16); // Node: 1152921504606847100, js2: 1152921504606847000
Number("0x1000000000000081"); // the same
```

`parseInt` and the `0x`, `0o`, `0b` forms of StringToNumber kept the value in a double and multiplied it by the radix at
each digit, which rounds at each digit above 2^53. §19.2.5 wants the nearest number for the radices 2, 4, 8, 10, 16 and 32,
§7.1.4.1 for every literal. Four tests of `@babel/parser` 7.29.0 find it ("radix above max safe integer"). Measured
2027-01-02 on main at 1b178651c: 485 of 4,000 random decimal texts wrong in `parseInt`, 0 in `Number` and `parseFloat`.

## Implementation Plan

- `src/runtime/wasmgc/values/string-number-grammar.ts`, `emitRadixInteger`: the one scan of an integer in a radix, for
  `parseInt` and for StringToNumber, in place of one loop in `parseInt` and three in `emitRadixPrefixParse`. It keeps the
  digits in an i64 mantissa; a digit that no longer fits counts as its place and, if it is not 0, as a sticky last bit, so
  the one conversion to a double rounds right for powers of two.
- `parseInt` in radix 10 takes the correctly rounded conversion of #8959 (`fromSpan`) when digits did not fit.

### Acceptance criteria

- `parseInt` and `Number` answer as Node for random texts in the radices 2, 4, 8, 10, 16 and 32.
- One digit loop in place of four, no slower for short texts.

## Result

Test: `tests/issue-11095-integer-texts.test.ts`. 6,000 random decimal texts and 6,000 in radices 2, 4, 8, 16 and 32, up to
340 digits, answer as in Node 25.9.

Speed, 2027-01-02, best of seven rounds of 3,000,000 calls, three runs by turns against main's conversion (in
ms, before / after): `parseInt` of short decimals 141-172 / 140-147, of short hex texts 153-194 / 152-200, `Number("0x…")`
178-226 / 178-229. Decimals of 17 to 20 digits, which were wrong, take 195 / 1,177-1,451.

Not part of this: the prefix `0x` has three more readers (`parseInt`, and two of BigInt texts), which could share one. In the other radices the specification allows an approximation above 2^53, and V8's rounds in groups of
digits. There js2 may differ from V8 in the last bits.
