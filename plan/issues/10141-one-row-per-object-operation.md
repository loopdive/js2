---
id: 10141
title: "One row per operation on objects, functions and variables: operands, types, effects and backends in one table"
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
depends_on: [10132]
related: [3000, 3521, 4523, 4603, 7000, 9568, 10053, 10132]
---

# #10141 — One row per operation on objects, functions and variables

## Problem

The fourth of the five groups of #10053: `object.*`, `class.*`, `closure.*`, `refcell.*`, `fnctor.*`, `extern.*`, `global.*` and
`slot.*`, 29 kinds. Each had a case in `effects.ts` and `operand-fates.ts`, an entry in up to three lists of backends, a line
in `TYPE_RULE_STATUS` saying why nobody checks it, and a builder method that made its result by hand.

## Implementation Plan

1. `core/operations/objects.ts` and `variables.ts` have the rows. New in `Operation`:
   - memory that a field of the instruction names: `{ field: "fieldName" }` and `{ global: "target" }`;
   - `slotRead` and `slotWritten`: the slot is a variable of the function, which any other instruction may use too, unlike
     the state of a loop in `slots`.
2. `runtime/object-verification.ts` has what no row can say. The lists of `object.new`, `closure.new`, `class.new`,
   `class.super_init` and `fnctor.new` against what their shape declares share one rule, `listProblems`, instead of five.
3. `global.*` keeps its rule in `verify.ts`: it compares the accesses of a whole function.
4. The builder makes results in `produce`, and instructions without one in `emitVoid`.

Reuses the readers of #10053 and #10132. Quality criterion: no list of these kinds outside the table, except in rules that
look at a shape.

**Acceptance:** identical bytes for the 805 programs; the verifier accepts nothing that it refused.

## Results (2026-12-27, on top of #10132)

- 805 of 805 programs give the same bytes, or the same refusal, as before.
- 20,940 samples of the 29 kinds with right and wrong types, shapes, lists, slots and results: effects, slots,
  `operandUses`, the answers of the four backends and the order of the kinds are the same. The verifier accepts nothing that
  it refused.
- It now also refuses a result of `object.set`, `class.set`, `refcell.set`, `global.set`, `slot.write`, `extern.propSet`,
  `class.super_init` and `object.temporary`, a missing result of `class.instanceof` or one that is no Wasm value, and a
  slot that is no whole number.
- Messages have one wording: `<operation> <operands> count must be <n>, got <n>` and `<operation> <operands> <index> must be
  <type>, got <type>`. Four older tests expected the old words.
- 354 lines less in `src/` (391 added, 745 removed), comments included.
- The test has tables of its own. Of 22 rows made wrong on purpose it finds 21. The last one, `fnctor.new` on the linear
  backend, changes nothing: that backend refuses its shape anyway.
- Per instruction `operandUses` takes 120 to 200 ns instead of 280 to 320; `ownEffectsOf` about 110, as before.

## Review (fresh context, 2026-12-27)

60,000 generated functions, also with nested buffers, operands from other blocks and parent classes, gave the same effects,
fates, slots and backend answers; nothing refused before is accepted. Fixed: the shared test helper broke two tests of
#10053; a type of the same kind but another identity read `must be object, got object`; ten changes to rules and to the order
of operands passed the new test, which now has the order of all operands and those rules; instructions without a result are
emitted in one method everywhere in the builder; stale comments; one lookup per instruction less in `effects.ts`.

One test of `issue-4603-checkinstr-roadmap-rules` was red on main: it took a callable result of `coerce.to_externref`
without the proof that the verifier asks for since. It now gives the proof, and expects the refusal without it.

Not changed: a message about `object.new` names the index of a field, not its name.
