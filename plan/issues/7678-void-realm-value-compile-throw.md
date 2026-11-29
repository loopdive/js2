---
id: 7678
title: "Prepared IR path: compile() throws on `\"\" + (void Error)` (use of SSA value null before def)"
status: done
completed: 2026-11-29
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
2. `lowerBinary`: the carrier plan no longer has its own producer. It takes the dynamic arm, whose `+` step
   (`lowerDynamicBinaryValues`) puts each operand on the carrier through `dynamicStoreOperand`, so an operand with no
   carrier refuses by name instead of yielding `null` (which both callers answered with a plain `Error`).
   Consequence: the carrier plan now also passes the dynamic arm's BigInt refusal (#7525), which it skipped.

**Same sentinel, other value-observing consumers (found while probing; each printed `NaN` for `undefined`).**
3. Template substitution (`templateSubstitutionToString`): `${void x}` converted the sentinel as a number.
4. Conditional join (`laneMixedConditional`): `c ? 1 : (0, void x)` and `c ? void 0 : void 1` joined as f64. The
   lane's arm typing now reads a value `void` by `isValueVoid` (parens, TS wrappers, a comma's right side), and two
   `undefined` arms join on the carrier.
5. Ordinary object literal (`lowerOrdinaryObjectLiteral`): `{ p: void x }` boxed the sentinel as a number; the
   initializer is lowered on the carrier, the path `{ p: undefined }` already takes.

**Structure.** All in `src/ir/from-ast.ts`, reusing `isValueVoid` / `irOperandFamily` / `dynamicStoreOperand`. Removed:
the carrier plan's duplicate `+` producer, `lowerCarrierConditional`'s own `void` arm (the dynamic hint already yields
`dyn.undefined` through parens) and `emitDynamicAdd`'s impossible "no result" branch. The file shrinks.

**Not changed.** The ordinary pipeline's output (measured below): `laneMixedConditional` and the carrier plan exist
only on the Prepared lane.

## Result
- `src/ir/from-ast.ts` 17043 → 17039 lines; `lowerBinary` 300 → 299. No other source file changed.
- **Probes vs node (fresh realm, each agreement with a wrong twin that throws):** 53 programs — 39 agree, 14 refuse or
  abort, 0 wrong, 0 exceptions out of `compile()`. On main every carrier `+` with a `void` operand threw (sloppy and
  strict, any operand: `void 0`, `void x`, `void Error`) and `${void Error}` answered a wrong value; with only the `+`
  fixed, the comma-`void` conditional arm, the two-`void` conditional and the object literal answered wrong values.
- **Discard siblings, all unaffected on main and after** (realm values `Error`, `TypeError`, `Object`, `Function`,
  `Array`, `String`, `Number`, `Boolean`): expression statement, comma left/right, `typeof`, `delete` of a
  non-reference, unused call result, `for` initializer and update, a getter read under `void` / comma (effect counted).
- **Refusals that remain (named, at compile time or as the function's abort):** `(void x) ?? y`, `(void x) === undefined`
  beside other operands, `a + (void 0)` with a parameter `a` (the function aborts; cause not traced), a nested
  conditional mixing a `void` arm with a carrier conditional, a template substitution that is a carrier conditional,
  `void nope` (undeclared identifier), array literals, BigInt literals.
- **Bytes (sha256 vs main 3a5a3d0329):** 6 Prepared programs without a value `void` (the `assert.js`+`sta.js` prelude,
  the prelude with `assert.throws`, carrier `+`, object literal, template + conditional, realm values) identical;
  ordinary pipeline 14 programs × gc/standalone (incl. `void` in a template, a conditional, an accessor literal and a
  `+`) identical.
- **Test:** `tests/issue-7678-void-realm-value.test.ts`, 4 agreement rows + 1 refusal, ~65 s; 3 rows fail on main.
- **Not done — the structural hazard stays.** The f64 NaN sentinel for a value `void` under a non-dynamic hint is
  still how the lane lowers `void`; every consumer that observes the value has to know it (`isValueVoid` is syntactic:
  parens, TS wrappers, a comma's right side). This slice fixed the four consumers the probes reached. Lowering `void`
  as `dyn.undefined` on the Prepared lane whatever the hint would remove the class, but changes the bytes of programs
  that use `void 0` numerically and was not attempted here.
