---
id: 8502
title: "Prepared IR path: BigInt.asIntN, BigInt.asUintN and BigInt(v) of an object"
status: done
completed: 2026-12-23
pr: 8676
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8377]
loc-budget-allow:
  # 2026-12-23: +8, all rows of the realm's own table: the statics' names, their members row, their selectors, and the
  # %BigInt% row held whole.
  - src/runtime/contracts/native-realm-catalog.ts
related: [7526, 7732, 8205, 8451]
---

# #8502 — BigInt.asIntN and BigInt.asUintN

## Problem (measured)

2026-12-22, on #8378: every read of `BigInt.asIntN` or `BigInt.asUintN` refuses the program ("dynamic operation
BigInt.asIntN is not reachable on this path yet"), 18 files of test262 among them. `BigInt(v)` of an object is a
run-time abort, and both functions need the same conversion.

## Implementation Plan

1. `src/ir/program/dynamic-bigint-width.ts` (new, one concern): both functions as one builder, over the realm's exact
   arithmetic row (`js.object.bigint-arithmetic`), without a new row. The answer is `v - (q << bits)`; `q` is
   `v >> bits`, and for asIntN `((v >> (bits - 1)) + 1) >> 1`. No case for 0 bits, a fitting value or a sign.
2. `dynamic-bigint.ts`: `bigintOf` takes ToPrimitive(v, number) first and has a second reader, ToBigInt, which differs in
   one kind (a Number is its TypeError). One message builder for both errors.
3. `dynamic-numeric-operators.ts`: exports its call of the arithmetic row (`bigintArithmetic`) instead of a second one.
4. The realm: `BigInt`'s row lists every own property and is no longer identity-only, as `Symbol`'s. The two functions
   are held only where the program reads them (`pinned`). Their selectors are appended at the end.
5. `realm-static-call.ts`: the exemption of an argument converted at dispatch is one table (`DISPATCH_CONVERTS`) for
   Symbol's and BigInt's statics instead of an arm per constructor.
6. Dispatch as `Symbol.for`'s (#8205): identity rungs, so a replaced or detached function behaves.

### Acceptance criteria

- The widths 0 to 128 agree with node for narrow and wide values of both signs; effects run in the specification's order.
- No second BigInt conversion and no second call of the arithmetic row in the IR.

## Results (2026-12-23, on #8377 at 2407304de4, main 4d55a254a3)

Prepared path (`TEST262_COMPILER_PATH=ir`), target standalone, both lists before and after:

| list | before | after |
|---|---|---|
| the 336 test262 files that use a BigInt | 145 pass | 163 pass, none lost |
| 640 control files | 402 pass, 238 skipped | the same |

Review of 2026-12-23, over all 28 files of the two functions (the list above holds 18 of them): 22 pass, before none.
The six open ones are the `wrapped-values`, `tobigint-errors` and `bits-toindex-errors` files, two each. Eight more
files pass through `BigInt(v)`.

### Size (standalone, bytes, 2026-12-23, against #8377 at c56f30f538)

| program | before | after |
|---|---|---|
| `console.log(BigInt("5"))` | 55,798 | 57,796 |
| `console.log(1n)` | 50,176 | 49,976 |
| a BigInt literal beside an own property named `asIntN` | 52,749 | 53,133 |

`BigInt(v)` holds the conversion of an object, which costs the 2 kB. The third program held both functions until the
review (63,796 bytes): their rungs now follow the source's read of `BigInt`, the only way to reach them.

### Review of 2026-12-23

- A program that names a `Symbol` of its own refuses ToPrimitive (#8037), and with it every program that also named
  `BigInt`. `bigintOf` now converts its primitives as before, and an object stops at the named abort. The two statics
  follow JSON.stringify's rule: no rung in such a program.
- `BigInt(f)` of a function took ToNumber's NaN for its text and threw a RangeError or TypeError. It now asks with the
  hint `order`, which reads the text itself: a built-in's is the SyntaxError, that of a function of the program, which
  the closure does not carry, the named abort.

## Not done

- `BigInt.asIntN(1n, v)`: ToNumber of a BigInt is a named run-time abort until #8378 makes it the TypeError.
- `BigInt.asUintN(bits, v)` of a negative `v` and a width past 2^24 throws V8's RangeError; V8 computes widths up
  to 2^30. The limit is the left shift's (#8377, #8742).
- `BigInt(f)` of a function of the program without its own conversion: the named abort, in node a SyntaxError.
- The two statics in a program that names a `Symbol` of its own: a named abort.
- `BigInt[k]` with a computed key aborts at run time, as `Symbol[k]` and `Math[k]` do.
- `bigint-tobigint-wrapped-values.js` (two files) needs BigInt objects: #8451.
