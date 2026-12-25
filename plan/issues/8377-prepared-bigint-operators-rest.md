---
id: 8377
title: "Prepared IR path: the remaining BigInt operators (/ % **, shifts, bitwise, ~, ++/--, compound assignment; BigInt on the Prepared path, part 5)"
status: done
completed: 2026-12-23
pr: 8431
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
  # 2026-12-23 (#8377): +25 lines on top of #8335's and #8349's (+33 against main): the calls of the BigInt
  # lowerings at the sites that own the operand values (prefix operator, `++`/`--`, the compound step), less three
  # refusal lines, and the BigInt question of the int32 fast paths (`isI32Pure`, `bigIntOperandsOf`). The lowerings
  # themselves are src/ir/dynamic/bigint-operators.ts.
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
   `**`. It is called from its callers and not from inside the shared producer `lowerDynamicBinaryValues`, as first
   planned (corrected after review, 2026-12-22 and 2026-12-23), because each caller has to ask before its own step that a BigInt
   does not survive: `lowerBinary` also sends the relational operators there, which the producer does not take, and
   `dynamicCompoundStep` has to ask before it turns the right-hand side into a Number. `**` and `**=` of dynamic
   values take the same two ways since main lowers them as the other operators (merge of 2026-12-23).
   `lowerBigIntCarryingPrefix` (`-`, `~`) and `lowerBigIntCarryingUpdate` (`++`, `--`, inside `dynamicIncrement`)
   join it in `src/ir/dynamic/bigint-operators.ts`. Three refusal sites in `from-ast.ts` go away.
   `isBigIntCarryingOperator` names the full set; unary `+` stays refused (ToNumber of a BigInt, #7526).

Out of scope: `BigInt.asIntN` / `asUintN`, `Object(1n)`, operators over operands the checker types `any` (#8378).

A shift count or an exponent beyond 2^24 whose result is not trivially small throws V8's RangeError ("Maximum BigInt
size exceeded"). The limit is this runtime's own: V8 computes results up to 2^30 bits, 2^24 bits are 2 MB. (Until
2026-12-23 this file called it a limit of memory, and it ended in a trap.)

The division works bit by bit: 262,144 by 131,072 bits takes about 9 s (measured by the review of 2026-12-23). A
division by limbs is #8742.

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

## Re-check (2026-12-22, at dd1f30375b): NOT MET for compile time and one test, fixed

1. **Compile time.** The BigInt question of the fix above walked a whole subtree and asked the checker at every node,
   again at every nesting level. Now:
   - a program that holds no BigInt asks nothing: the int32 fast paths get their predicate through
     `bigIntOperandsOf`, which is `undefined` unless `holdsBigInts()` (#8349's resolver answer);
   - with a BigInt, `computesWithBigInt` keeps its answer per node, and asks the checker only at operands that are
     not operators themselves. Typing a nested operator makes the checker type everything below it again, which was
     the quadratic part; an operator's answer is its operands'.

   Compile time in seconds of `function f() { var a = 1; return (a<<0)|(a<<1)|…; }` with n terms, without and with
   `var big = 1n;` in the program (own script over the Prepared entry, `node --stack-size=6000`, best of 2, on a
   machine under a load above 50, so the absolute figures are high):

   | n | before this PR (6b31dc6c31) | re-checked head (dd1f30375b) | now |
   |---|---|---|---|
   | 100 | 0.07 / 0.05 | 0.18 / 0.14 | 0.09 / 0.05 |
   | 200 | 0.09 / 0.08 | 0.60 / 0.58 | 0.10 / 0.09 |
   | 400 | 0.18 / 0.18 | 3.14 / 2.99 | 0.21 / 0.21 |
   | 800 | 0.49 / 0.49 | 25.21 / 21.72 | 0.57 / 0.56 |

   Two things this table does not cover, both measured and neither from this fix:
   - the same chain at module level (`var a = 1; var r = (a<<0)|…;`) is far from linear before this PR already:
     115 s for 800 terms at 6b31dc6c31, 113 s now (190 s at the re-checked head);
   - a chain of BigInt operators (`(a<<0n)|(a<<1n)|…` over `var a = 1n`) takes 0.33 / 0.57 / 1.8 / 8.8 s for
     100 / 200 / 400 / 800 terms. The predicate here is not the cause (the figures are the same with and without
     the per-operand rule); the route's own question `isBigIntOperand` is asked of both operands at every level
     (#8349). Not fixed here.
2. **`tests/issue-7570-prepared-bitwise-not.test.ts`.** Its row "refuses an unsupported BigInt operand" pinned the
   refusal of `~n`; it is now an acceptance case against node (`~1n`, and a wide operand). The merge queue does not
   run that file for a PR that leaves it untouched: `quality` runs the root test files a PR changes, the guard suite
   (`tests/guard-suite.json`) and a pinned few, and 7570 is in neither list. So the correction is here and #8397
   needs none.
3. The `from-ast.ts` grant above names the current figure.

A program with a BigInt-typed value but no BigInt literal and no use of `BigInt` would not hold the family; the only
source of one would be a BigInt typed array, whose constructors this path does not know yet (`unknown class
"BigInt64Array"`). When they arrive, `holdsBigInts` has to answer yes for them.

After this fix (2026-12-22, census as above, both lists): 336 BigInt files 144 pass, 640-file list 402 pass and 238
skipped, none lost. Bytes against dd1f30375b: all 99 files without a BigInt and all 60 with one are identical.

### Review of PR 8469 (2026-12-22, at 94521f010d): ToPrimitive's hint

#8349's hint fix is merged in. The helpers of this branch (`binary` over the whole operator table, `unary`) asked with
hint "default" too and now ask with "number".

## Review of 2407304de4 (2026-12-23): NOT MET for texts only, fixed

- The size limit: named as this runtime's own, and a RangeError instead of a trap. The kernels answer null as for a
  zero divisor; one constant (`MAX_BIT_COUNT`) serves shifts and powers.
- `0n << 4294967295n` answered right, but allocated 512 MB of limbs first; zero now ignores the count.
- `2n ** -1n` says "Exponent must be positive", as node does.
- The grant above, plan step 4, and the cost of the division.
- `beyondLonger` is the one "longer of two lengths" of the sum and the bitwise operators.
