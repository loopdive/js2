---
id: 8378
title: "Prepared IR path: numeric operators on a BigInt the checker cannot see, and ToNumber's TypeError for a BigInt"
status: in-review
assignee: ttraenkler/claude-es2026-temporal
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8377]
related: [7526, 8349, 8363, 8377, 8444]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-22 (#8378): +19 lines on top of #8335's, #8349's and #8377's: `lowerBitwiseOperands`, the one reader of a
  # nested bitwise operator's two operands (its two callers lose their own pairs), the named conversion of
  # `lowerPreparedNumberCall` (ToNumeric for `Number(v)`, ToNumber for `isNaN` / `isFinite`) and two imports. The
  # BigInt lowerings are in src/ir/dynamic/bigint-operators.ts and src/ir/realm/realm-static-call.ts.
  - src/ir/modules/module-bindings.ts
  # 2026-12-22 (#8378): +3 lines, one more case of the condition that gives a binding the dynamic kind; the decision
  # itself is `numberMayBeBigInt` in src/ir/dynamic/source-dynamic-provenance.ts.
---

# #8378 — numeric operators on a BigInt the checker types as `any`

## Problem (measured)

#8349 and #8377 give every numeric operator a BigInt arm, but the front end takes it only where the checker types
an operand with a BigInt member. An operand typed `any` (a parameter without annotation, a member of an untyped
object, a `var` redeclared with another type) keeps the Number lowering: ToNumber and an f64 operation. A BigInt
arriving there stops in the named run-time abort (`ToNumber of a BigInt, or a numeric operator the BigInt route does
not reach (#7526)`). `+` and the comparisons do not have this gap.

```js
function mul(a, b) { return a * b; }
mul(2n, 3n);                      // aborts; node: 6n
var x = 0n; var x = { y: 0n };
x.y++;                            // aborts; node: 1n
```

**Files it stops** (2026-12-22, branch `claude/8377-prepared-bigint-operators-rest`, census
`scripts/ir-census/prepared-census.mts --harness real --jobs 2` over the 192 files of the 336-file BigInt list that
do not pass there, with and without a prototype of the fix): **4 files** pass with the prototype and not without it,
`language/expressions/{postfix,prefix}-{increment,decrement}/bigint.js`. The count covers this list only.

## Implementation Plan

Decision (lead, 2026-12-22): take the BigInt route for a dynamic operand where the **program holds the realm's
BigInt family** (a BigInt literal or a use of `BigInt`), the resolver answer `holdsBigInts` that #8349 added for the
relational operators. A program without a BigInt keeps today's lowering and today's bytes.

Target structure: no new module, each change beside the code it extends.

1. **Route** (`src/ir/dynamic/bigint-operators.ts`): `takesBigIntRoute` answers yes for a carrying operator on the
   Prepared lane where an operand is typed BigInt **or** the program holds BigInts. The refusal for a typed operand
   without a route is unchanged. One predicate for every caller (`lowerBigIntCarryingBinary`, `…Prefix`, `…Update`).
   A binary numeric operator with an operand that is no carrier (a Number, a string) asks for typed operands only:
   a BigInt beside a Number throws, and the Number lowering's ToNumber (step 3) throws that TypeError. So `v * 2`
   keeps its Number lowering and its Number result in every program.
2. **What the program's types take for a number** (`src/ir/dynamic/source-dynamic-provenance.ts`): to the checker
   `a * b` of two untyped operands is a number, and so is every local, call, member and `let` that holds it. The
   provenance therefore answers a numeric operator from its operands' own provenance (`mayBeBigInt`), in place of the
   constant "a number": the carrier where both operands may be the dynamic value. Only a member or a call a library
   file declares `number` (`s.length`, `Number(v)`) ends the question, so `Number(p) * TA.BYTES_PER_ELEMENT` stays a
   Number. A top-level `let`/`const` typed as a number asks the same question for its home (`numberMayBeBigInt`).
   Reuses the contract table `NUMERIC_OPERATORS` and the walk every other rule of that module asks.
3. **ToNumber of a BigInt is a TypeError** (`src/ir/program/dynamic-value-kinds.ts`, `dynamic-value-chains.ts`): with
   step 1 no operator that should compute reaches ToNumber's BigInt arm, so the arm throws what §7.1.4 asks for
   instead of aborting. It joins the Symbol arm (`type-error`); the `abort` role and `BIGINT_ABORT.toNumber` are
   removed, not kept beside it. Where the compiler itself, not the source, turns a carrier into an f64 (an argument
   or a result with a numeric ABI), a BigInt is a named run-time abort (`numberRepresentation`): the TypeError there
   would be a wrong answer a program can catch. Unary `+` of a BigInt-typed operand is no longer refused on the Prepared lane
   (`refuseBigIntToNumber`).
4. **`Number(v)` reads ToNumeric** (§21.1.1.1): `realmToNumber` takes whether the call is `Number(v)` (`isNaN` and
   `isFinite` read ToNumber and throw) and, in a program that holds BigInts, lowers a carrier through one helper,
   `numberOfNumeric` (`src/ir/program/dynamic-numeric-operators.ts`, beside the other ToNumeric expansions):
   ToPrimitive with hint number, then a BigInt's decimal digits read as a Number, which is the correctly rounded
   value; anything else is ToNumber. `new Number(v)` and `Number` as a function value
   (`dynamic-wrapper-constructors.ts`) call the same function. No new realm row.
5. **ToPrimitive's hint** (`dynamic-value-chains.ts`): the numeric and relational operators of #8349 and #8377 asked an
   object's `[Symbol.toPrimitive]` with hint "default"; §7.1.3 and §7.2.13 ask with "number". `primitivesOf` takes the
   hint.
6. **The int32 fast path** (`src/ir/numeric/i32-pure-bitwise.ts`, `from-ast.ts`; found by #8377's review): the
   question whether a bitwise operand may be a BigInt is the provenance's `mayBeBigInt` instead of the checker's type,
   so an untyped operand counts. The cache is keyed by predicate.
7. **A carrier operand of a nested bitwise operator** (`lowerBitwiseOperands`): `(id(5) & id(5)) | 0` stopped at
   "Phase 1 requires matching operand types for '&'", with Numbers too. On the Prepared path a carrier operand is now
   read by ToNumber after both operands have their values. A pair that may be BigInts never gets there (6).

### Acceptance criteria

- The 4 files pass; no file of the 336-file and 640-file lists that passed at the base stops passing.
- A program that holds no BigInt and compiled at the base compiles to the same bytes (measured, not argued).
- The byte cost in programs that hold a BigInt is measured and stated.
- No program answers differently from node: a shape that is not reached stops by name (measured with a differential
  probe, below).
- Code quality: no new module, no second route predicate, no arm kept beside the one that replaces it
  (`abort` role removed), `from-ast.ts` grows only by call-site lines.

## Result

2026-12-22, base 94521f010d (#8377), this branch's final source. Census: `scripts/ir-census/prepared-census.mts
--harness real --jobs 2`, one run over both lists.

| Set | Base | This branch |
| --- | --- | --- |
| 336 BigInt files | 144 pass | **153 pass** |
| 640 control files | 402 pass, 238 skipped | 402 pass, 238 skipped |

No file lost. The nine gained: the four `{postfix,prefix}-{increment,decrement}/bigint.js`,
`unary-plus/bigint-throws.js`, `BigInt/prototype/toString/a-z.js`, `Number/bigint-conversion.js`,
`toFixed-tonumber-throws-typeerror-bigint.js`, `touint16-tonumber-throws-bigint.js`.

Bytes over 159 test262 files with `assert.js` and `sta.js` prepended: **99 of 99** without a BigInt are identical; the 60
with one grow by 179 to 322 bytes (12,319 together, 0.15 %).

Differential probe against node (about 190 programs over operators, nesting, calls, locals, members, conversions and
hints): no program with a wrong answer that this branch introduces. Two wrong answers also occur at the base:
`BigInt64Array.BYTES_PER_ELEMENT` (the constructor is not held; the BigInt64Array slice) and `let i = 0; i = a > b`.

## Not done

- `Number.isInteger(5n)` and the other static predicates are refused on this path as before (`static predicate
  operand lowered as dynamic`), independent of BigInt.
- Compile time of long operator chains grows faster than linearly from about 400 terms, for `a + a + …` without a
  BigInt too and at the base as here (same times to within 3 %): #8444.
- `let i = 0; i = a > b; return i` over untyped operands does not answer the Boolean, at the base as here, without a BigInt
- Speed is not measured: no benchmark program mixes BigInt with dynamic Number arithmetic.
- `(a * b).toString()` on a Number whose type the checker does not know stops at the named gap "member read 'toString'
  of a number needs Number.prototype's properties", at the base as here.
- **JSON follow-up:** the serializer is #8363 (PR 8436). Once it is on main, SerializeJSONProperty still needs its BigInt
  steps: `toJSON` is looked up on a BigInt too, and a BigInt that remains is a TypeError.
