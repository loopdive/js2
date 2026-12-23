---
id: 8840
title: "The verifier, the operand rename and the async rewrite read the instruction table"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [4070, 8838]
---

# The last hand-written lists of operand fields

## Problem

[#8838](8838-annotated-ir-source-view.md) put the operand and buffer fields of every instruction kind into one table,
`src/ir/core/instruction-fields.ts`. Three functions still listed the kinds by hand (main 0e7217ba01, 2026-12-23):

- `collectUses` in `src/ir/runtime/verify.ts` (244 lines);
- `renameDirectOperands` in `src/ir/passes/inline-small.ts` (269 lines);
- `rewriteInstruction` in `src/ir/async/async-linear-prepare.ts` (160 lines).

Each new instruction kind had to be added to all of them.

## Implementation Plan

- `mapDirectUses` in `src/ir/core/instruction-fields.ts` is the write side of `directUses`, as `mapNestedBuffers` is of
  `forEachNestedBuffer`. It returns the same object when nothing changed. The rename and the async rewrite call it. The
  async rewrite keeps its refusals: the control kinds, `await`, `gen.start` and `gen.yield`.
- The verifier uses `directUses`. One kind differs: an `if` reads `thenValue` and `elseValue` after its arms, which
  define them, so the scope walk checks only `cond` when the `if` starts (`usesAtEntry`). The rule for support
  references allows every `if`, so it needs no exception.
- The lookup in the table throws for a kind without a row and names it. This keeps the guard of
  [#4070](4070-ir-verify-collectuses-never-exhaustiveness.md) and extends it to all readers of the table.
- Quality criterion: none of the three lists instruction kinds to say which fields hold operands.
- Correctness criterion: byte-identical Wasm, same compile time.

## Not done here

`docs/ir/ir-module.schema.json` lacks 36 of the 98 kinds. The table cannot generate it, because the schema also types
the fields that are not operands (names, shapes, operators), and nothing writes or reads the serialized form yet. It
belongs to the serializer in [#3030](3030-ir-interchange-contract.md).

## Result

- About 630 fewer lines in `src/`.
- All 98 kinds, old switches against the new code with full, single, empty and no-op renames: no difference, except that
  `directUses` also lists the arm values of an `if`, which `usesAtEntry` leaves out as before. The async rewrite refuses
  the same 22 kinds.
- 805 programs of `scripts/prepared-byte-identity.mts` and Acorn (2,726,681 bytes): byte-identical to main 0e7217ba01.
- Compile time of Acorn, three alternating runs each: 31.8, 32.9, 35.1 s on main; 30.4, 33.0, 38.4 s here. The box was
  getting slower during the runs, so no difference can be read from this.
- `tests/issue-4523-type-rule-coverage.test.ts` failed on main in four tests: it pinned a list of 79 kinds by hand, and
  there are 98. The list is gone (the `Record` type already covers every kind), the totals are counted again.
