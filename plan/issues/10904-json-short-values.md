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
   for the next escape and copies what stands before it as a whole, where the units before the last escape were many.
   A flat string is not sent through `flatten`.
5. Offset in the same layer: the two functions of the number formatter that copy a buffer's first units into a string
   share `firstUnits`, and its prologue uses the shared idioms.

## Acceptance criteria

- The same texts as node on both backends: numbers around the powers of ten and two, fractions, strings with an escape at
  every place, lone surrogates, cut and joined strings, a buffer that grows within a string.
- No loss for objects, records, short strings and small integers beyond what the layout of machine code moves.
- Quality: one body for both ways of a string, no second copy of a number's text.

## Result

µs for a list of 1,000 values, fastest of alternating processes, wasm-opt -O3, 2027-01-01, against main 82ad2a79e4:

| Values                        | WasmGC before | after | linear before | after | V8  |
| ----------------------------- | ------------- | ----- | ------------- | ----- | --- |
| timestamps                    | 259           | 55    | 284           | 48    | 37  |
| `String(timestamp)`, each     | 235           | 96    | 231           | 82    | 65  |
| decimals                      | 78            | 37    | 67            | 33    | 31  |
| square roots (17 digits)      | 174           | 99    | 152           | 100   | 38  |
| nine digits                   | 37            | 29    | 33            | 26    | 20  |
| six digits                    | 26            | 21    | 23            | 20    | 15  |
| three digits                  | 19            | 16    | 15            | 14    | 10  |
| one digit                     | 10.8          | 10.2  | 7.0           | 7.3   | 5.7 |
| strings, 4 units              | 27            | 25    | 24            | 22    | 11  |
| strings, 10 units             | 40            | 39    | 43            | 41    | 14  |
| strings, 20 units             | 65            | 65    | 78            | 51    | 20  |
| strings, 120 units            | 313           | 265   | 396           | 194   | 34  |
| lines of text with few quotes | 534           | 490   | 540           | 308   | 105 |
| an escape every few units     | 292           | 297   | 243           | 176   | 148 |
| parsed objects                | 228           | 222   | 188           | 182   | 100 |

77 programs of the earlier issues (objects, records, dictionaries, mixed data) stay the same on average on both
backends, each between 6 % faster and 6 % slower. Objects with two or three small integers are 2 to 4 % slower.
`String(x)` of a decimal takes 3 % longer on WasmGC, and 12 % longer in a program that also has `JSON.stringify`: the
formatter has two callers there, so wasm-opt no longer builds it into the first one.

Tests: `tests/issue-10904-json-short-values.test.ts`.

## Limits

- A short string costs 25 ns, V8 11: each goes through two calls and is tested unit by unit. Testing without branches,
  four units at a time or after one copy as a whole was slower on V8.
