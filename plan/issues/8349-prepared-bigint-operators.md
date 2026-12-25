---
id: 8349
title: "Prepared IR path: exact BigInt +, -, *, unary - and comparisons (BigInt on the Prepared path, part 4)"
status: done
completed: 2026-12-23
pr: 8408
assignee: ttraenkler/claude-es2026-temporal
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8335]
related: [7525, 7526, 7731, 7732]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-21 (#8349): +2 lines on top of #8335's +3: the import of the BigInt operator lowering and the unary
  # minus arm's two lines, less one line `lowerBinary` loses. The lowering is the new module
  # src/ir/dynamic/bigint-operators.ts.
  # 2026-12-22 (#8349 review): +2 lines, the resolver's `holdsBigInts` answer and the lowering host's field that
  # reads it (the relational lowering asks it, `dynamic-comparison-lowering.ts`).
---

# #8349 — BigInt operators and comparisons on the Prepared path

## Problem (measured)

After #8335 a BigInt literal is a value, but every operator on one still stops: the front end refuses a numeric
operator whose operand the checker types as BigInt (`dynamic numeric operator on a BigInt operand (#7526)`), and the
legalization aborts at run time for `+` of two BigInts and for any comparison of a BigInt with a number or a string.
The standalone runtime has no arbitrary-precision arithmetic to call: the legacy compiler folds BigInt constants and
otherwise computes in i64, so only parse, format, equality and ordering of the wide carrier exist.

Base: branch `claude/8335-prepared-bigint-literals` at ff5b260c18 (2026-12-21),
`scripts/ir-census/prepared-census.mts --harness real --jobs 3` over the 336 positive non-Temporal files that stop at
a BigInt in the official IR run of main 16b7a835: **54 pass**. Of the 282 others, 154 stop first at a BigInt
operator.

## Implementation Plan

Scope: `+`, `-`, `*`, unary `-`, the four relational operators and loose equality, each exact at any width; a
BigInt mixed with another type in arithmetic is the TypeError; a BigInt compared with a Number, a string or a Boolean
is compared by mathematical value. Out of scope, still refused by name: `/`, `%`, `**`, shifts, bitwise operators,
`~`, `++`/`--`, compound assignment, and a `-`/`*`/unary `-` whose operands the checker cannot type as BigInt (a
parameter without annotation): those keep ToNumber and its run-time abort.

- **Runtime kernel** — new `src/runtime/wasmgc/values/bigint-arithmetic-bodies.ts`: one function
  `(a, b, operation) -> carrier` over sign and base-2^32 magnitude (`readMagnitude`, `compareMagnitudes`,
  add / subtract / schoolbook multiply, `canonicalCarrier`: narrow where the value fits i64, else wide with a trimmed
  magnitude, the form carrier equality relies on). New `bigint-comparison-bodies.ts`: the BigInt × BigInt ordering as
  an f64 over the existing `buildBigIntCarrierCompareDefinition` (#7403, reused, not rewritten), and BigInt × Number
  exactly (the Number's integral part as limbs from its bits, then its fraction; NaN has no order). The operation
  codes are the shared contract `src/shared/contracts/bigint-arithmetic.ts`.
- **Realm rows** — `js.object.bigint-arithmetic`, `js.object.bigint-compare`, `js.object.bigint-compare-number`,
  declared where their #7732 siblings are (`manifest.ts`, `ordinary-object-callables.ts`,
  `native-realm-requirements.ts`); their bodies' rows are a family module of their own,
  `src/backend/wasmgc/resources/native-bigint-operator-rows.ts`, spread into the source objects' table like
  `PROXY_ROWS` (`bigIntCarriers` moves there from the table's file).
- **Legalization** — new `src/ir/program/dynamic-numeric-operators.ts`: `bigintArithmeticOr` (two BigInts: the row;
  one: the TypeError; none: the Number arm) used by the dynamic `+`'s numeric arm (`additionBuilder`, replacing the
  abort role of `ADD_ROLE`) and by the new `-` / `*` helpers; `negate`; `bigintOrder` (BigInt against BigInt, string
  through StringToBigInt, anything else through ToNumber), which `dynamic-comparisons.ts` folds against zero for the
  relational operators and loose equality. `operandsHold` / `choose` move from `comparisonBuilders` into
  `dynamic-operand-kinds.ts`, shared by both modules instead of copied.
- **Front end** — new `src/ir/dynamic/bigint-operators.ts`: `takesBigIntRoute` (an operand has a BigInt member, the
  lane is Prepared and the operator is carried; otherwise the existing refusal) and the two lowerings, which emit the
  operator's helper symbol over both operands on the carrier (`NUMERIC_OPERATORS`, `IR_DYN_NEGATE_FN` beside the
  relational helpers in `shared/contracts/dynamic-operator-helpers.ts`). `from-ast.ts` calls them at the binary
  site and the unary-minus site.
- **Provenance** — `source-dynamic-provenance.ts`: a value the checker types with a BigInt member is the carrier
  (one test beside the checker-`any` test), so a function returning `x * y` has the dynamic result contract and a
  BigInt flowing into a typed slot is seen.

### Acceptance

- Correctness: the answers of node for sums, differences and products across the narrow / wide edge (2^63, 2^64,
  -2^63), signs, unary minus, object operands through ToPrimitive, the mixed-type TypeError, and comparisons with
  BigInt, Number (fractions, beyond 2^53, NaN, infinities, -0), string and Boolean; each test also runs with one
  wrong expectation, which must throw.
- No pass lost on the 640-file regression list of #8335 (400 sampled passing files, ES2018 / ES2026 passing lists,
  every passing file with BigInt in its path) or on the 336-file list.
- Code quality: no i64 shortcut that can wrap; one arithmetic row parameterised by operation rather than one per
  operator; the existing carrier ordering reused; the kind tests shared, not copied; `from-ast.ts` grows by the two
  call sites only and `lowerBinary` does not grow; the row table's file does not grow.

## Result

See the PR body for the measured before / after.

### Review (2026-12-22, at 1020572e93): two fixes

1. **Operand order.** A numeric operator finished ToPrimitive of both operands before ToNumeric of the left one, so a
   left Symbol threw after the right operand's `valueOf` had run. `binary` (`dynamic-numeric-operators.ts`) now
   throws for a left Symbol before it converts the right operand.
2. **A BigInt the checker does not see, ordered against a Number.** `id(5n) < 6` (also against a Boolean, out of a
   Map, out of `valueOf`) took ToNumber and its abort: one dynamic and one f64 operand lowered to ToNumber and an
   f64 compare (`dynamic-comparison-lowering.ts`). Where the program holds the realm's BigInt family (the resolver's
   new `holdsBigInts`), that pair now takes the relational helper, which has the BigInt arm. A program without
   BigInts keeps its code.
3. Small: `lowerBigIntCarryingBinary` looks each operator table up on its own; `unlessRole` lost its one-valued
   parameter (`unlessTypeError`); one over-long comment line wrapped.

### Review of PR 8469 (2026-12-22, at db7511e9c3): ToPrimitive's hint

The relational and the numeric helpers asked an object's `[Symbol.toPrimitive]` with hint "default"; §7.2.13 and §7.1.3
ask with "number". Since fix 2 above, `L[0] >= 2` in a program that names BigInt took that helper, so it regressed
against main (hint "number" at cf1d8e8887, "default" at db7511e9c3). Two untyped operands (`L[0] < L[1]`) got "default" on
main too. `primitivesOf` now takes the hint; `+` and loose equality keep "default". A program without BigInt that
relates two untyped values therefore changes its bytes.

## Ordering a function (2026-12-23)

The hint fix above let the relational operators share ToNumber's conversion of a function, which answers NaN for its
source text. `f < "g"` was then false instead of the named abort main has (node compares the text and answers true for
`function () {}`). The relational operators now have a variant of their own for a function (`order` in
`to-primitive-variants.ts`): hint `number` for its own methods, the abort where the text itself is needed. Rows in
`tests/issue-7354-l0a-relational.test.ts`, with and without a `Symbol` in the program.
