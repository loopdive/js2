---
id: 10132
title: "One row per operation on dynamic values: operands, types, effects and backends in one table"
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
depends_on: [10053]
related: [2949, 3053, 3795, 3954, 4603, 7104, 7106, 10053]
---

# #10132 — One row per operation on dynamic values

## Problem

The third of the five groups of #10053: `dyn.*`, `box`, `unbox`, `tag.test` and `coerce.*`. Their type rules were about 430
lines of `verifyInstrStructure`, most of them one rule written 20 times: this operand is dynamic, that result is one. The
builder said it another 13 times, and `effects.ts` and `operand-fates.ts` had a case for each.

## Implementation Plan

1. `core/operations/dynamic-values.ts` has the rows. New in `Operation`:
   - `runsCode`: it may run code of the program, always or where a field is set (`dyn.eq` where `loose`). It then reads and
     writes any memory, and anything has the operands. Calls (group 5) need the same.
   - the fate `converted`: `carried`, or `read` where the result is a number.
   - the type `dynamic`, and the result `none`.
2. `operation-verification.ts` checks each value of an operand that is a list, and that a result which the row names exists.
3. `dynamic-verification.ts` has what no row can say: tags and partitions, the members of a union, counts, callables.
4. The builder checks the operands in one method, `#onDynamic`.

Reuses the readers of #10053. Quality criterion: no rule about one operand or one result of these kinds outside the table.

**Acceptance:** identical bytes for the 805 programs; the verifier accepts nothing that it refused.

## Results (2026-12-27, on top of #10053)

- 805 of 805 programs give the same bytes, or the same refusal, as before.
- 34,000 samples of the 24 kinds with right and wrong types, results and tags: effects, slots, `operandUses`, the answers of
  the four backends and the order of the kinds are the same. The verifier accepts nothing that it refused.
- It now also refuses a wrong result of `tag.test`, `dyn.truthy`, `dyn.typeof`, `dyn.to_string`, `dyn.object_tag`,
  `dyn.to_number` and `dyn.eq`, and any result of an operation that has none, those of #10053 included. A row that names
  a result needs one: `string.*` and `memory.grow` passed without. An operand that is an argument of another block has a
  type now. Six older tests expected the old words. Messages read `<operation> <operand> must be <type>, got <type>`.
- 560 lines less in `src/` (363 added, 923 removed), comments included.
- The test has tables of its own. It finds 16 of 16 rows made wrong on purpose.
- The builder no longer checks the counts of `dyn.publish_argc` and `dyn.arguments_length` nor the target of
  `dyn.instanceof_fn`: the verifier does.

## Review (fresh context, 2026-12-27)

Effects, fates, the tag domain, nested buffers and the order of the kinds held. Per instruction, ownership and the type
check got faster, effects stayed the same within the noise. Fixed: six older tests with the old messages; a wrong row of
`coerce.from_externref` passed the new test; a kind without a rule of its own has to be listed again, or it does not
compile; unused imports and stale comments in `verify.ts`; `result: "none"` for every operation that has no result; one
helper, `valuesOf`, for the values of an operand; `#onDynamic` takes only `dyn.*`.

Not changed:

- `dyn.to_string`, `dyn.json_stringify` and `dyn.object_tag` can call code of the program (`toString`, `toJSON`), but their
  rows, like the old switch, say that they do not. Five programs that use one without its result still make the call, so
  no wrong answer is known. It would change bytes, so it is not for this step.
- A row may name `reads` beside `runsCode`, which then has no effect. None does.
