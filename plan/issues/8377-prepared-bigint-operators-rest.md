---
id: 8377
title: "Prepared IR path: the remaining BigInt operators (/ % **, shifts, bitwise, ~, ++/--, compound assignment; BigInt on the Prepared path, part 5)"
status: in-review
assignee: ttraenkler/claude-es2026-temporal
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8349]
related: [7525, 7526, 7732, 8335, 8378]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-22 (#8377): +19 lines on top of #8335's and #8349's: the calls of the BigInt lowerings at the sites that
  # own the operand values (prefix operator, `++`/`--`, the compound step, `**` and `**=` on a dynamic slot), less
  # three refusal lines. The lowerings themselves are src/ir/dynamic/bigint-operators.ts.
---

# #8377 — the remaining BigInt operators on the Prepared path

## Problem (measured)

After #8349 a BigInt computes under `+`, `-`, `*`, unary `-` and the comparisons. Every other operator on an operand
the checker types as BigInt is still refused at selection (`dynamic numeric operator on a BigInt operand (#7526)`,
`'**' on a dynamic operand`).

Base: branch `claude/8349-prepared-bigint-operators` at 1020572e93 (2026-12-21),
`scripts/ir-census/prepared-census.mts --harness real --jobs 3` over the 336 positive non-Temporal files that stop at
a BigInt in the official IR run of main 16b7a835: **121 pass**. Of the 215 others, 62 stop first at one of these
operators (31 refused at selection, 23 fail on the run-time abort, 8 on `**`).

## Implementation Plan

Target structure (the layering of #8349, extended, with no new arm beside an existing one):

1. **Runtime kernels, each in a module of its own** under `src/runtime/wasmgc/values/`:
   - `bigint-division-bodies.ts`: quotient and remainder (binary long division of the magnitudes, truncating toward
     zero) and exponentiation by squaring.
   - `bigint-bit-bodies.ts`: the shifts and `& | ^` over the two's complement of a sign-and-magnitude carrier.
   - Each is a function `(anyref, anyref, i32 flag) -> externref` that the existing arithmetic row
     `js.object.bigint-arithmetic` calls. **No new realm row**: the row's operation code selects the kernel, so
     the manifest, the callable declarations and the realm requirements are unchanged.
   - Reuse instead of copies: the operand locals, the operand read and the canonical result of
     `bigint-arithmetic-bodies.ts` become exports (`operandSlots`, `readOperands`, `canonicalCarrier`, `allocate`,
     `limbOrZero`, `multiplyMagnitudes`). The arithmetic body's own slot table is rebuilt on `operandSlots`.
   - A RangeError (zero divisor, negative exponent) is a null answer: the row cannot throw, the legalization does.
2. **Contract** (`src/shared/contracts/`): `BIGINT_ARITHMETIC` gains the eight operations;
   `BIGINT_ARITHMETIC_RANGE_ERRORS` names the null answers' messages. `NUMERIC_OPERATORS` gains `/ % ** << >> >>> & | ^`.
   `UNARY_NUMERIC_OPERATORS` describes each one-operand operator as a binary one with a constant of the operand's
   type (`-v` is `v * -1`, `~v` is `v ^ -1`, `++`/`--` subtract -1/1, ToNumeric is `v * 1`). This replaces #8349's
   separate `negate` builder: one `unary` builder serves all five.
3. **Legalization** (`src/ir/program/dynamic-numeric-operators.ts`): the two builders `binary` and `unary`, found by
   helper symbol through one map (`expansionOf`), which also takes two lines out of the legalization's dispatch.
   The Number arm is the operator's `IrBinop`, `math.pow`, or the exact remainder function the front end already
   uses.
4. **Front end**: `lowerBigIntCarryingBinary` moves from `lowerBinary` into the shared producer
   `lowerDynamicBinaryValues`, so a binary operator and its compound assignment take the same route.
   `lowerBigIntCarryingPrefix` (`-`, `~`) and `lowerBigIntCarryingUpdate` (`++`, `--`, inside `dynamicIncrement`)
   join it in `src/ir/dynamic/bigint-operators.ts`. Three refusal sites in `from-ast.ts` go away.
   `isBigIntCarryingOperator` names the full set; unary `+` stays refused (ToNumber of a BigInt, #7526).

Out of scope: `BigInt.asIntN` / `asUintN`, `Object(1n)`, operators over operands the checker types `any` (#8378).

A shift count or exponent beyond 2^24 with a result that is not trivially small traps (`unreachable`): no memory
holds the result, and V8 throws a RangeError ("Maximum BigInt size exceeded") the realm does not model.

### Acceptance criteria

- Correctness: the 62 files' first stop is gone or moved; no file of the 336 that passed at the base stops passing;
  no file of the 640-file regression list stops passing (census, `--jobs 2`).
- Each operator agrees with node on values on both sides of the i64 boundary, on both signs, and on its errors
  (`tests/issue-8377.test.ts`).
- Code quality: no new realm row and no second copy of the operand read or of the canonical result; `from-ast.ts`
  grows by the call sites only (+19 lines, granted above) and `lowerBinary` stays within its budget; `native-source-objects.ts` is untouched; every new module has its row in
  `scripts/compiler-boundaries.json`.

## Result

Measured 2026-12-22 with `scripts/ir-census/prepared-census.mts --harness real --jobs 2` on this branch (it contains
#8349's review fixes and main at b96f08b9a0):

| Set | Base (#8349) | This issue |
|---|---|---|
| 336 BigInt files | 121 pass | **144 pass** |
| 640-file regression list | 402 pass, 238 skipped as negative | 402 pass, 238 skipped, 0 lost |

No file that passed at the base stops passing. Of the 62 files that stopped at these operators, 23 pass; the others
moved to a later stop: `Object(1n)` operands (the `bigint-wrapped-values` and `bigint-non-primitive` files), and 4
files whose operand the checker cannot type as BigInt (`var x` redeclared as an object, then `x.y++`), which is
#8378.

Seven TypedArray files of the list timed out in the census run under a machine load above 40; rerun alone they fail
as they did at the base. They hold no operator of this issue.
