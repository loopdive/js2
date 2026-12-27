---
id: 10152
title: "One row per operation on values and control: every kind of instruction is in one table, and the lists beside it go"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
goal: maintainability
depends_on: [10141]
related: [3000, 3520, 4070, 4523, 4603, 9373, 10053, 10132, 10141]
---

# #10152 — One row per operation on values and control

## Problem

The last of the five groups of #10053: constants, calls, intrinsics, operators, `select`, `raw.wasm`, control flow, iterators
and suspensions, 32 kinds. While they had no row, each reader needed two ways to answer: the row, and a `switch` for the
rest. `IR_INSTR_FIELDS`, `LAYOUTS`, `isDescribed`, `DescribedKind` and the 60 lines of `TYPE_RULE_STATUS` existed only for that.

## Implementation Plan

1. `core/operations/values.ts`, `control-flow.ts` and `iteration.ts` have the rows. New in `Operation`: `control` (nothing
   that touches memory crosses it) and `anySlots` (it touches slots that it does not name).
2. `instruction-fields.ts` holds one table of all kinds. A kind without a row does not compile, and one that the compiler
   did not see throws in `rowOf`.
3. `runtime/value-verification.ts` has what no row can say: constants, operators, the two arms of `if` and `select`,
   clauses of `switch`.
4. `effects.ts`, `operand-fates.ts` and `backend-legality.ts` lose their second way. What stays is what depends on more than
   the kind: the callee of a call, the operator, the intrinsic, the constant.
5. The builder makes the results of these kinds in `produce`. Its five methods for `iter.*`, which nobody calls, go.

Reuses the readers of #10053, #10132 and #10141, `NUMBER_OPERATORS` of #9373 and `call-effects.ts`. Quality criterion: no list of
kinds outside the table, except the one that says which kinds have no rule beyond their row.

**Acceptance:** identical bytes for the 805 programs; the verifier accepts nothing that it refused.

## Results (2026-12-27, on top of #10141)

- 805 of 805 programs give the same bytes, or the same refusal, as before.
- About 16,300 samples of the 32 kinds with right and wrong types, lists, slots and results: effects, slots, `operandUses` and
  the answers of the four backends are the same, but for `unary` operators with a result that is no number, which the
  verifier refuses. The verifier accepts nothing that it refused.
- It now also refuses a result of an instruction that has none, `iter.done` without an i32 result, a condition of a type that
  is no Wasm type, and a `discSlot` that the function does not have.
- One wording changed: `iter.done resultType must be i32, got <type>` (was `i32 (bool)`).
- 552 lines less in `src/` (539 added, 1,091 removed), comments included.
- The test has tables of its own. Of 27 rows made wrong on purpose it finds 24. The other three change nothing: which
  backend has a constant, and what becomes of the operands of an operator, depends on the constant and the operator.
- A text that the builder refuses for want of a scope no longer uses up a value number; `issue-3525-source-map-builder-scopes`
  expects that now.
- `issue-9373` was red on main in 11 cases, because operators had been added and its lists had not. They have them now.

## Review (fresh context, 2026-12-27)

No wrong output, no lost check. Fixed: `ownEffectsOf` had become up to 50 ns slower (a second lookup, rows of different object
shapes); four rows did not say that there is no result; an unknown kind gave an unclear error in the effects; two unread
parts of the rows were not named; stale comments. `ownEffectsOf` now takes 60 to 75 ns, about 5 more than before, and
`operandUses` a fifth of the time.

Open as before: nobody checks that the slots exist which the catch clause of `try` and the delegation of `gen.yield` name.

## Left

No code in `src/` makes `iter.new`, `iter.next`, `iter.done`, `iter.value`, `iter.return`, `gen.push`, `gen.epilogue`,
`gen.yieldStar`, `gen.setReturn`, `async.return` or `async.throw` any more. Their types, rows and lowering can go in a change of
their own.
