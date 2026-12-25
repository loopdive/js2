---
id: 9412
title: "ToInt32 of a number that is an int32 takes a truncation"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [3739, 8485, 9292, 9313, 9407]
assignee: "ttraenkler/claude-octane"
---

# ToInt32 of an int32 without a truncation

## Problem

crypto spends 78 % of its time in `am3`, which converts three f64 to int32 in each pass: `this_array[i]&0x3fff`, `this_array[i++]>>14` and
`l&0xfffffff`. All three are int32 values in f64. `emitWasmInt32Coercion` looks at the exponent and then runs `i32.trunc_f64_s`,
for which V8 rounds, converts, converts back, compares and branches.

### Measured on 48e5aff1b2

ns per conversion, minimum of 12, two series: independent conversions, and in brackets each waiting for the one before.

| Numbers | today | with the bias first | the bias, then i64 |
| --- | --: | --: | --: |
| int32 | 1.25 (7.3) | 0.77 (3.8 to 4.2) | 0.76 (3.8) |
| fractions below 10^4 | 1.25 (7.3) | 1.78 (7.4) | 2.52 (4.9) |
| half of each | 1.25 (7.3) | 1.25 (5.6) | 1.6 (4.4) |
| integers up to 2^45 | 2.3 (5.8) | 2.5 (5.8) | 2.5 (4.9) |
| up to 2^80 | 1.7 (4.9) | 1.8 (5.0) | 1.7 (5.0) |

## Implementation Plan

1. `emitWasmInt32Coercion`, the one owner of the conversion: the low word of `number + 1.5 * 2^52` first. Converted back, it is the number
   exactly where the number is an int32. Every other number takes the way it takes today.
2. The constant that #9313 has for the same purpose moves to `src/shared/contracts/integer-bias.ts`, and both use it.

- **Quality criterion:** no second conversion, no new scratch variable, no caller changes.
- **Cost:** a fraction takes 0.5 ns longer. The way through i64 would save the i32 branch but doubles that, so it was not taken.

## Result (2026-12-25)

CPU µs per run, minimum / median, node 22.24, after `wasm-opt -O4`, every build in its own process, builds alternating, 6 rounds of 12, load 1.7 to 4.4.
"Here" has #9407 as well. V8 ran right after.

| Program | base 48e5aff1b2 | with #9407 | here | V8 |
| --- | --: | --: | --: | --: |
| navier-stokes | 5921 / 6250 | 4765 / 4932 (other series) | 4845 / 5363 | 2607 / 2752 |
| crypto | 10820 / 11200 | 10262 / 15958 (other series) | 8788 / 8998 | 2257 / 2311 |

Series on the busier box, 3 to 14 rounds: richards 87 / 96 and 87 / 104, deltablue 302 / 433 and 300 / 401, raytrace 816 / 1248 and 804 / 880,
splay 6969 / 8427 and 6702 / 8307. No difference beyond the noise.

Module size in bytes with both issues, raw and after `wasm-opt -O4`:

| Program | base | here |
| --- | --: | --: |
| navier-stokes | 296991, 254507 | 300587, 257001 |
| crypto | 462635, 408437 | 474388, 417844 |
| richards | 241189, 199181 | 242396, 200154 |
| deltablue | 282867, 231872 | 284134, 232895 |
| raytrace | 323708, 274036 | 325151, 275224 |
| splay | 244781, 201913 | 246023, 202927 |

### What crypto still pays for

Hand-edited modules, on top of the two issues:

- **The call of `am3`, about 14 % at least:** 66395 calls per run of 11 passes each. A second call with `n = 0` in front of each one costs
  1250 µs, for the types and numbers of boxed arguments alone. The dynamic lookup of `am` (3 %) and the boxes at the caller come on top. The method is a
  parameter, `BigInteger.prototype.am = fn;`, so a direct call needs the values that reach `fn`.
- **The digits as f64, about 12 %:** 8253 to 7255 without the test that a digit is an int32. No fact says yet that an array holds
  only int32 values.
- The carry as an i64 instead of an f64 changed nothing (7035 to 7104).

## Review (2026-12-25, fresh context)

No wrong result found: 103 million numbers agree with node, among them random bit patterns, integers and halves over the whole 32-bit range, the
neighbours of 2^31 to 2^85 and of the bias itself, both zeros, NaN, the infinities and subnormals. The first test cannot answer wrongly: it gives
the low word only where that, converted back, equals the number. The comment on `emitWasmInt32Coercion` says so now.
