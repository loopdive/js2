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
4. **Front end**: one lowering, `lowerBigIntCarryingBinary`, serves a binary operator, its compound assignment and
   `**`. It is called from three places and not from inside the shared producer `lowerDynamicBinaryValues`, as first
   planned (corrected after review, 2026-12-22), because each caller has to ask before its own step that a BigInt
   does not survive: `lowerBinary` also sends the relational operators there, which the producer does not take;
   `dynamicCompoundStep` has to ask before it turns the right-hand side into a Number; and `**` never reaches the
   producer (`emitExactNumericExponentiation`).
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

## Review (2026-12-22, at 6b31dc6c31): NOT MET, fixed

1. **HIGH: the int32 fast path read a nested `& | ^ << >>` as an int32 from its syntax.** Over BigInts that operand
   is a carrier of any size: wrong answers (`((x<<8n)|(x>>8n))`), missing TypeErrors (`(x&1n)|2`) and compiler
   crashes (`x=(x&1n)|(x&4n)`). Fixed where the purity analysis decides its leaves
   (`src/ir/numeric/i32-pure-bitwise.ts`): `isI32PureExprIR` takes the lane's BigInt predicate, and a nested bitwise
   leaf holds only if nothing it is computed from may be a BigInt (`computesWithBigInt`, which is why
   `(x&3n)+(x&1n)|…` is caught through the `+`). The pure names exclude a BigInt-typed local where they are
   computed (`i32PureNamesOf`, beside the dynamic-carrier exclusion), which also covers the array-element user of
   the names. `tryLowerFusedI32Binary` asks the same question once at its entry, since none of its arms computes a
   BigInt. The five `from-ast.ts` users of the analysis go through one wrapper, `isI32Pure`. A lane without the
   predicate, and a program without a BigInt-typed expression, take the same decisions as before: of 99 passing files without a BigInt, 99 compile to identical bytes (harness included); the 60 with one grow by 48 to 142 bytes, which is item 2's shared helpers.
   Tests: 10 programs in `tests/issue-8377.test.ts` (every case of the review, bitwise operators nested on both
   sides, names, loops, the six Number mixes, a BigInt-typed binding that holds a Number).
2. **MEDIUM: duplication in the runtime bodies.** `storeAndCarry` is exported with a target array and a borrow form,
   and is the only "store the low limb, keep the carry" step: sum, difference, product, the division's shift-in and
   subtraction, the left shift, the right shift's rounding and the bitwise negation use it. `subtractInto` is the one
   borrow loop (`subtractMagnitudes` and the division's `R -= b`); `compareLimbsBelow` is the one top-down limb
   comparison (`compareMagnitudes` and the division's `R >= b`). `I32`, `I64`, the kernel's definition type and its
   flag parameter are exported once from `bigint-arithmetic-bodies.ts`; `i64Const` moved to `emit-idioms.ts` beside
   `i32Const` (four copies gone). `buildBigIntShiftDefinition` is 29 lines over `shiftLeft`, `shiftRight` and
   `lostBits`; `buildBigIntQuotientDefinition` is 50 lines over `divisionStep`. The kernels' answers were compared
   with node on 420 random operand pairs (0 to 5 limbs, both signs, limbs of all zeros and all ones) through
   `/ % + - * << >> & | ^ < >=`: all equal.
3. **LOW.** The comment on a dynamic `**` says what holds now. Plan step 4 is corrected above with the reason. The
   prefix operators and the update operators have a table each (`PREFIX_OPERATORS`, `UPDATE_OPERATORS`), so neither
   the exclusion by hand nor the cast is left.

After the fix (census as above, `--jobs 2`, both lists): 336 BigInt files 144 pass, 640-file list 402 pass and 238
skipped; no file changed its verdict against the run before the fix.
