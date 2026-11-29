---
id: 7678
title: "Prepared IR path: compile() throws on `\"\" + (void Error)` (use of SSA value null before def)"
status: in-progress
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7676, 7673]
---

# #7678 — `void` of a realm value throws out of `compile()`

## Problem
On main 615c99fad0 the Prepared path throws out of `compile()` for `var out = "" + (void Error);`:
`PreparedIrProgramInvariantError: … use of SSA value null before def in block 0` (`<module-init>`). node answers
`"undefined"`. Hard rule: never an exception out of `compile()`. Found by the #7676 review; with #7676, `void Math`
takes the same path.

## Acceptance
- No exception out of `compile()`; `void e` evaluates `e` for its effects and yields `undefined`.
- Every "evaluate and discard" sibling (comma, expression statement, `typeof`, `delete` of a non-reference, unused
  call result, `for` update) with a realm value agrees with node or refuses.
- Bytes of Prepared programs without `void` and of the ordinary pipeline are unchanged.
- Code quality: one rule (a value `void x` where the value is observed is the carrier's `undefined`), applied at the
  consumer that owns each site; no new predicate, `src/ir/from-ast.ts` does not grow.

## Implementation Plan
**Cause — not the realm read, and not the discard.** `lowerDiscardedExpression` lowers `Error` to a `js.object.intrinsic`
read whose result nobody uses; that is fine, and every discard site already works (table below). The operand that
breaks is the `void` itself: under a non-dynamic hint `lowerExprUnchecked` lowers a value `void x` to an **f64 NaN
sentinel** (right for a numeric reader, wrong wherever the value is observed — `operand-admissibility.ts`,
`OperandFamily "undefined"`). `"" + (void x)` is not a provable `+`, so on the Prepared lane it takes the carrier's
`+` (`provenAdditiveOperands` → `{ carrier: true }`, #7354 L0b). `src/ir/from-ast.ts:lowerBinary` then wrote
`emitDynamicAdd(carrierOperand(lhs)!, carrierOperand(rhs)!)`: `carrierOperand` answers `null` for the sentinel
(`boxConcreteToDynamic` boxes no `undefined` family), the `!` hid it, and a `null` SSA id reached the verifier. Any
`void` operand does it (`"" + (void 0)` too); the realm value is incidental.

**Fix, at the consumer.**
1. `lowerBinaryOperands`: under the carrier plan a value-`void` operand is lowered on the carrier (the dynamic hint,
   under which `void` already yields `dyn.undefined`) — the existing "keep the operand on the carrier" arm, widened.
2. `lowerBinary`'s carrier arm: the `!` becomes the named refusal every other carrier operand has
   (`dynamicStoreOperand`, role "conversion operand"), so an operand with no carrier refuses instead of throwing.

**Same sentinel, other value-observing consumers (found while probing; each printed `NaN` for `undefined`).**
3. Template substitution (`templateSubstitutionToString`): `${void x}` converted the sentinel as a number.
4. Conditional join (`laneMixedConditional`): `c ? 1 : (0, void x)` and `c ? void 0 : void 1` joined as f64. The
   lane's arm typing now reads a value `void` by `isValueVoid` (parens, TS wrappers, a comma's right side), and two
   `undefined` arms join on the carrier.
5. Ordinary object literal (`lowerOrdinaryObjectLiteral`): `{ p: void x }` boxed the sentinel as a number; the
   initializer is lowered on the carrier, the path `{ p: undefined }` already takes.

**Structure.** All in `src/ir/from-ast.ts`, reusing `isValueVoid` / `irOperandFamily` / `dynamicStoreOperand`. Removed:
`lowerCarrierConditional`'s own `void` arm (the dynamic hint already yields `dyn.undefined` through parens) and
`emitDynamicAdd`'s impossible "no result" branch. Net line count unchanged.

**Not changed.** The ordinary pipeline: its selector refuses each of these shapes before from-ast, and `laneMixedConditional`
and the carrier plan exist only on the Prepared lane.
