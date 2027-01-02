---
id: 9950
title: "Preserve signed zero and C truth values in floating constant expressions"
status: in-review
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: c
goal: ir-full-coverage
sprint: Backlog
related: [9535]
---

# Floating constants in C

The compiler review found a mismatch in static storage. On 5d49e835797fd,
the four-bit probe returned 1 under Node WASI and 7 from Clang. A test of
the same evaluator's scalar conversions returned 4 for NaN where Clang
returned 123. A C condition compares its operand to zero, so NaN is true.

## Implementation Plan

- In `src/frontend/c/constants.ts`, reuse the numeric results of C's
  arithmetic conversions. Eliminate the formatting and reparsing that
  drop the sign bit. Keep the integer path on bigint.
- Use one comparison with zero for constant scalar conditions and conversion
  to `_Bool`. Reuse it in `src/frontend/c/counted-loops.ts` and
  `src/frontend/c/preprocessor.ts` where they inspect the evaluator's result.
  Leave runtime lowering and static data writers unchanged.
- Extend `tests/issue-9535-c-frontend.test.ts` with sign-bit checks on
  float and double initializers and their counterparts computed from
  arguments. Check positive and negative zero in each operand position.
  Compare conditional, logical and boolean conversion results with Clang.
- Accept when the byte-level probes and existing C operator and fixture
  tests pass, with one definition of C constant truth and no text round trip.

## Results on 2026-12-27

The original evaluator and its two consumers were loaded from
`5d49e835797fd` for the control. The same C inputs ran through the patched
frontend on Node 25.9.0 with WASI. For the native reference, Apple Clang 21
compiled each program with `-O2 -fwrapv -ffp-contract=off`.

| Probe | Original WASI | Patched WASI | Clang |
| --- | ---: | ---: | ---: |
| Review example, sign bits of `-0.0`, its two products with 1 and `+0.0` | 1 | 7 | 7 |
| Six float signs and all bytes against runtime | 65 | 7 | 7 |
| Six double signs and all bytes against runtime | 65 | 7 | 7 |
| NaN in `_Bool`, `?:`, `!`, `&&`, and `\|\|` | 4 | 123 | 123 |

The low six bits of each byte probe are the signs of the folded values.
Bit 6 flags a difference from the runtime array. Both signs of zero and
both operand orders are covered. All 28 tests in
`tests/issue-9535-c-frontend.test.ts` passed, including six native builds.
Typecheck, Biome lint, Prettier and `git diff --check` passed. Only the C
frontend changed, so no test262 run was made.

For an isolated timing, multiply 997 constants by 1.0, with a left operand
of `i / 17` stored as float except every third value as double. After ten
warmup passes, time 100 passes per sample, 15 samples per version. The
median for 99,700 folds went from 9.07 to 6.26 ms, checksum
2920623.529411764 both times. The timings varied widely and give no
estimate of whole-program compile speed.
