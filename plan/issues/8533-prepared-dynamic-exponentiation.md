---
id: 8533
title: "IR path: `**` and `**=` on operands of any type"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: []
related: [4787, 7183, 7354, 8377]
---

# IR path: `**` and `**=` on operands of any type

## Problem

On the Prepared path `id(2) ** 3` stops the compile: `'**' on a dynamic operand in <module-init>`. `*` on the same
operands compiles. `**` had its own route in `from-ast.ts` (#4787): an early exit from `lowerBinary`, its own operand
lowering, and an emitter that demands a checker proof of two exact numbers. The proof belongs to the ordinary
pipeline's selector, which still asks for it before it claims a function. The Prepared path has no selector, so every
operand the checker does not type as a number was refused, or ended in a producer invariant (`2 ** -(3 ** 2)` over a
`var`: "operands lost their exact checker-proven number types").

Measured 2026-12-22 on main `eb67fb97`, all 124 ES2016 files, `TEST262_COMPILER_PATH=ir`, target standalone: 83 pass,
41 do not. 25 of the 41 stop at `**` (23 in the module body, one in a closure, one at the invariant).

## Implementation Plan

`**` is one more ToNumeric operator, so it takes the route `- * / %` take, and the special route goes away.

- `src/ir/analysis/operand-admissibility.ts`: `isNumericArithmeticOperator` names `**`. The two exclusions of `**=`
  (`compoundRhsReadsToNumber`, `compoundWriteAdmissible`) go.
- `src/ir/from-ast.ts`:
  - `lowerBinary` loses the early exit; `lowerExactNumericExponentiation` and
    `checkerProvesExactNumericExponentOperand` go. The operands come from `lowerBinaryOperands`, the conversions from
    `lowerDynamicBinaryValues`, as for `*`.
  - `emitNumberBinary`'s `**` row emits the `math.pow` intrinsic on two f64 values, with no proof of its own.
  - `lowerCompoundAssignment` loses the two refusals of `**=` (a dynamic slot, a dynamic Script property).
- The ordinary pipeline's claims do not change: `exactNumericExponentiationAdmissible` in the selector still decides
  them.
- BigInt operands stay refused by `refuseBigIntDynamicOperand`, which now sees `**` like every other operator. The
  BigInt route of #8377 puts its own step before `lowerDynamicBinaryValues` in `lowerBinary`, and `**` arrives there.

Correctness criteria:

- Both operands are evaluated, then the left one is converted, then the right one (§13.15.3); a Symbol throws a
  TypeError.
- `**=` reads its target once, before the right-hand side, for a slot, a member, an element, a mapped parameter, a
  captured variable and a Script property.
- The 25 ES2016 files pass, and no file that passed is lost.

Quality criteria: no code path of `src/ir/from-ast.ts` tests for `**` except the row of `emitNumberBinary`; the file
gets shorter; no new helper beside an existing one.
