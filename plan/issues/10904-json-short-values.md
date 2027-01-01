---
id: 10904
title: "JSON.stringify writes numbers and strings straight into its buffer"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: numbers, strings, json
goal: performance
related: [9239, 10755, 10765, 10827]
origin: "Left open by #10827 (project lead: overtake V8)."
---

# #10904 — Short strings and numbers as JSON

## Problem

µs for a list of 1,000 values, WasmGC, linear memory and V8:

- timestamps such as `Date.now()`: 259, 284, 37. An integer above 2^31 went through a formatter that divides once per
  digit in f64;
- decimals: 79, 68, 31. Each became a string first, which was then copied;
- six digits: 26, 23, 15. The digits were counted by divisions, then divided a second time;
- strings with 120 units: 313, 396, 34. Each unit was tested and written by itself.

## Implementation Plan

1. `number-short-decimals.ts`: an integer below 2^53 is its own shortest text, so it is answered without the general
   algorithm. `number_toString` leaves only int32 to the radix formatter, so `String(Date.now())` gains as well.
2. `json-output-bodies.ts`: `buildJsonNumber` lets the number formatter (`number-ryu-to-buffer.ts`) write into the text's
   buffer. `buildJsonAppend`, the copy of a finished string, is deleted. `numberTextFunctions` hands out both functions of
   the formatter.
3. `buildJsonInteger` counts the digits by comparisons and takes the remainder from the quotient.
4. `buildJsonString` has two ways over the same steps. The one for up to 16 units writes unit by unit. The other one looks
   for the next escape and copies what stands before it as a whole; where that was little, it writes the next 64
   units one by one. It knows how long its room lasts before it calls for more.
   A flat string is not sent through `flatten`.
5. Offset in the same layer: the two functions of the number formatter that copy a buffer's first units into a string
   share `firstUnits`, and its prologue uses the shared idioms.
6. `number_toString` makes every text in one buffer, held in a global, and copies it into the string. Before, each call
   made a buffer of its own.
7. `memberValue` writes small integers without the call for values of any kind.

## Acceptance criteria

- The same texts as node on both backends: numbers around the powers of ten and two, fractions, strings with an escape at
  every place, lone surrogates, cut and joined strings, a buffer that grows within a string.
- No loss for objects, records, short strings and small integers beyond what the layout of machine code moves.
- Quality: one body for both ways of a string, no second copy of a number's text.

## Result

µs for a list of 1,000 values, fastest of alternating processes, wasm-opt -O3, 2027-01-01, against main 82ad2a79e4:

| Values                        | WasmGC before | after | linear before | after | V8  |
| ----------------------------- | ------------- | ----- | ------------- | ----- | --- |
| timestamps                    | 260           | 54    | 283           | 46    | 37  |
| `String(timestamp)`, each     | 235           | 74    | 229           | 74    | 65  |
| `String(decimal)`, each       | 63            | 49    | 52            | 50    | 62  |
| decimals                      | 78            | 37    | 67            | 33    | 31  |
| square roots (17 digits)      | 174           | 99    | 152           | 100   | 38  |
| nine digits                   | 37            | 29    | 33            | 26    | 20  |
| six digits                    | 26            | 21    | 23            | 20    | 15  |
| three digits                  | 18.4          | 19.0  | 15            | 13.5  | 10  |
| one digit                     | 10.8          | 10.5  | 7.0           | 7.3   | 5.7 |
| strings, 4 units              | 27            | 25    | 24            | 22    | 11  |
| strings, 10 units             | 40            | 39    | 43            | 41    | 14  |
| strings, 20 units             | 65            | 65    | 78            | 51    | 20  |
| strings, 120 units            | 327           | 278   | 399           | 190   | 39  |
| lines of text with few quotes | 575           | 539   | 547           | 308   | 108 |
| an escape every few units     | 296           | 295   | 242           | 156   | 150 |
| chat text with three emoji    | 143           | 111   | 92            | 87    | -   |
| 20 emoji                      | 320           | 270   | 221           | 215   | -   |
| 20 to 28 line breaks          | 193           | 183   | 133           | 127   | -   |
| parsed objects                | 226           | 219   | 189           | 180   | 102 |

77 programs of the earlier issues (objects, records, dictionaries, mixed data) are 4 % faster on average on both
backends. Objects with two or three small integers gain 2 to 7 %.

The digits that the formatter works with are no longer the shortest ones for an integer below 2^53: 70 is `(70, 0)`, not
`(7, 1)`. Its only reader writes the same text for both.

A fresh-context review compared about a million units of numbers and strings with node on both backends and found no
difference. It found the test of these digits, which is adapted, long strings of escapes alone (up to 31 % slower, now as
in the table), a second test of the same number, and comments out of date.

A second review read steps 6 and 7 and the new test for room. It compared about 480,000 units with node, also with texts
that end around the largest kept buffer, and found no difference. It found tests that counted the formatter's parts, and
that a limit which was too lax passed the tests; now it fails them. Its proposal to delete the switch
`JS2WASM_NUMBER_TO_STRING_INTEGER_FASTPATH` is left out: nine files of the program's formatter contract carry it, which is
a change of its own.

Tests: `tests/issue-10904-json-short-values.test.ts`.

## Limits

- Single small cases are slower: lists of one digit on linear memory by 5 % (0.3 ns each), lists of two or three digits on
  WasmGC by 3 %, strings of 17 to 20 units on WasmGC by 0 to 6 %, `toFixed` by 3 to 4 %.
- A short string costs 25 ns, V8 11: each goes through two calls and is tested unit by unit. Testing without branches,
  four units at a time or after one copy as a whole was slower on V8.
