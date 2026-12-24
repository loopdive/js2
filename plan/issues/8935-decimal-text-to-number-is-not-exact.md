---
id: 8935
title: "Text to number is off by one unit in the last place for one decimal in five"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: hard
reasoning_effort: high
task_type: bug
area: runtime
language_feature: number-conversion
goal: core-semantics
sprint: current
related: [2654, 4234, 7351]
---

# #8935 — text to number is off by one unit in the last place for one decimal in five

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). `Number(text)`, `+text` and `parseFloat(text)` give a neighbouring double for many decimals. The Prepared path on both
backends, the ordinary pipeline and the published 0.71.0 agree with each other and differ from Node.

Measured with 300 random decimals: 63 differ.

| Kind of text (50 each) | Differ |
| --- | ---: |
| shortest form of a random double, `String(x)` | 10 |
| 17 significant digits | 18 |
| 18 to 29 significant digits | 17 |
| integer of up to 25 digits | 3 |
| fraction with a 3-digit integer part | 6 |
| integer with an exponent from -50 to 29 | 9 |

So `Number(String(x)) === x` fails for about one double in five, if the doubles are spread over all exponents.

| Text | JavaScript | js2 |
| --- | --- | --- |
| `5.026269088384129e-84` | 5.026269088384129e-84 | 5.02626908838413e-84 |
| `0.00045966625197323445` | 0.00045966625197323445 | 0.0004596662519732345 |
| `3.518437208883201171875e13` | 35184372088832.016 | 35184372088832.01 |
| `9007199254740992.99999999999999999999` | 9007199254740992 | 9007199254740994 |
| `2.5e-324` | 5e-324 | 0 |
| `7.4e-324` | 5e-324 | 1e-323 |

The other direction is right: 250 random doubles print as in Node through `String`, `toFixed`, `toPrecision` and
`toExponential`.

## Cause

`buildApplyDecimalExp` (`src/runtime/wasmgc/values/decimal-scale-bodies.ts`) multiplies or divides once by a power of ten from
a table. Its comment states the limit: above 10^22 the entry is itself rounded, so the result is "within one ulp of correct".
The digits after the first 18 or so are dropped, which decides ties the wrong way. #2654 left the exact method out.

## Implementation Plan

- Keep the present single operation where it is exact: at most 2^53 as mantissa and a power of at most 10^22.
- Otherwise use a method that rounds correctly for every input: Eisel-Lemire with an exact fallback, or a comparison of the
  candidate double with the decimal in big-integer arithmetic. The module that prints doubles already has multi-word
  arithmetic; reuse it if it fits.
- One routine serves `Number`, `parseFloat`, `JSON.parse` and the ordinary pipeline. No second copy.

## Acceptance criteria

1. 100,000 random decimals of the six kinds above read as in Node, and so do the texts of the second table.
2. `Number(String(x)) === x` for 100,000 random doubles, subnormal ones among them.
3. Reading short decimals such as `12.5` is not slower than before; measure it.
