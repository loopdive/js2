---
id: 9373
title: "One row per number operator: operand and result kind, bitwise operation and backends in one table"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
goal: maintainability
related: [2949, 3499, 3733, 8963, 9051, 9052]
---

# #9373 — One row per number operator

## Problem

An operator of `binary` or `unary` is described in seven places: four switches in `verify.ts` (what it takes and answers,
for each of the two kinds), a list per experimental backend in `backend-legality.ts`, and the mapping of a JS bitwise
operator to its i32 operation in `binary-instructions.ts`. The switches answer "no rule" for an operator that someone
forgot, so the gaps are silent: `f64.abs`, `f64.sqrt`, `f64.floor`, `f64.ceil` and `f64.trunc` had no type rule, and
Porffor accepted every unary operator but one, although its emitter throws on the reinterpretations and drops
`i32.wrap_i64` and `i64.extend_i32_*`.

This is the first group of a larger step: each IR operation is described once, and types, effects and backend support
follow. Memory effects have their table since #9051 and #9052, operands since `instruction-fields.ts`.

## Implementation Plan

1. `src/ir/core/number-operators.ts` (new): one row per `IrBinop` and `IrUnop`, as data. A missing row does not compile.
   A row holds the kind of the operands, the kind of the result, the i32 operation of a JS bitwise operator and the
   experimental backends that have the operator. WasmGC and linear memory have all of them.
2. `verify.ts`: `binary` and `unary` share one rule that reads the row. Its four switches go.
3. `backend-legality.ts`: both lists of binary operators go, and the two exceptions for unary ones.
4. `binary-instructions.ts`: the mapping goes, and the bitwise operators get a function of their own; before, six
   conditions `isJsBitwise && …` were spread over one function of 130 lines.
5. `isWordOperator` moves from `operator-ranges.ts` to the table, for the five modules that ask it.

**Reused:** the shape of `instruction-fields.ts`. **Not moved:** constant folding and value ranges. They compute with
values, have their own complete tables, and a table in `core` must not import an analysis.

**Correctness:** the output of the 805 programs of `scripts/prepared-byte-identity.mts` stays the same byte for byte.
**Quality:** a new number operator needs one row for its types and backends, and no module keeps a second list of them.

## Results (2026-12-25, on top of #9055)

- 805 of 805 programs give the same bytes, or the same refusal, as before.
- The five operators without a type rule have one. Porffor refuses the five that its emitter lacks when the program is
  checked, instead of throwing or emitting a wrong program later.
- `tests/issue-9373-number-operators.test.ts` checks both.
