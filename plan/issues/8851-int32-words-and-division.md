---
id: 8851
title: "Prepared path: an int32 stays an i32, and its quotient by a constant is an i32 division"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
related: [3741, 3758, 8011, 8485, 8845]
loc-budget-allow:
  # 2026-12-23 (#8851): one operator more in the list of IR operators and in the verifier's list of i32 results.
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
---

# #8851 — An int32 stays an i32, and its quotient by a constant is an i32 division

`(x / 10) | 0` of an int32 `x` widens `x` to f64, divides there, and converts the quotient with the whole of ToInt32. The
same happens to a `const a = x | 0` that a later operator reads. The pilot of #8845 measured what it costs: the Date
fields written in JavaScript were 20 to 40 % slower than the hand-written ones, only because of their divisions.

## Implementation Plan

A pass over IR values, not a case of the syntax-driven fast path in `from-ast.ts` (#3758): the proof needs only the
definition of the operand, and holds wherever the operand comes from.

| module | change |
| --- | --- |
| `src/ir/passes/forward-int32-words.ts` | new: a widened i32 or the result of a signed bitwise operator goes to `js.bit*` and `i32.trunc_sat_f64_s` as the i32 it is; so does its quotient by a constant of 2 to 2^31 - 1 |
| `src/ir/passes/narrow-bitwise-results.ts` | exports its operator set, which the new pass uses. It runs first and keeps the results that have no other use |
| `core/nodes.ts`, `verify.ts`, `constant-fold.ts` | the operator `i32.div_s` |
| `program-middleend-ir.ts` | the pass runs on standalone programs, after `narrowBitwiseResults` |

Acceptance: node's answer for every sign, both int32 limits and every divisor that must stay in f64; no slower program; no change to `from-ast.ts`.

## Result (2026-12-23, branch `claude/int32-division`, against main `150b81f6e0`, Node 22.24, 4 cores)

Time per iteration, best of 14 interleaved rounds; bytes of the unoptimized program.

| loop | before | after | V8 | bytes before | bytes after |
| --- | ---: | ---: | ---: | ---: | ---: |
| decimal digits (`(v / 10) \| 0`) | 96 ns | 16 ns | 12 ns | 24,344 | 24,260 |
| divisions by 3 and 7 | 27.6 ns | 4.6 ns | 4.2 ns | 24,407 | 24,228 |
| shifts and xor of `const` words | 16.2 ns | 9.6 ns | 1.2 ns | 24,310 | 24,304 |
| binary search (`((lo + hi) / 2) \| 0`) | 562 to 601 ns | 567 to 583 ns | 31 ns | 53,313 | 53,307 |

The binary search keeps its f64 division, because `lo + hi` is not a proven int32.

test262: the 278 files of `language/expressions` for division, the bitwise operators and the shifts have the same verdict
before and after (249 pass).

A result that is used mostly as a number and once as a word costs a few bytes more: 391 instead of 389 for a function
with four such uses, which got faster all the same.

Open:

- Library functions compiled from source do not take the pass yet. None divides an int32 today; the Date fields will.
- `Math.floor(x / n)` and `Math.trunc(x / n)` without `| 0` still divide in f64.
- Found on the way, also on main: `let n = v | 0; while (n > 0) { const q = (n / 10) | 0; n = q; }` with an untyped
  parameter `v` aborts at run time ("Phase 1 requires matching operand types for '|'"); with `var` it runs.

Tests: `tests/issue-8851-int32-words.test.ts`.
