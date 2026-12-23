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
- 805 programs of `scripts/prepared-byte-identity.mts`, and Acorn on the Prepared path (2,776,435 bytes): byte-identical to
  main.
- Correction for #8838 and #8839: their Acorn comparison ran on the ordinary pipeline, because `compile` of `src/index.ts`
  ignores the option without `version: 1` and the Prepared entry. Repeated on `src/test262/test262-prepared-entry.ts`: each
  merge has the same Acorn bytes as its first parent.
- That repeat showed that the table made the compiler slower: in a CPU profile of Acorn (about 35 s) the walks over the IR
  took 1.9 s before #8838 and 3.2 s with the table. A keyed read of a literal with 98 keys costs about 60 ns. The rows are
  now read through a `Map`, and `forEachInstrDeep` leaves early at an instruction without buffers: 2.5 s against 2.1 s,
  about 1 % of the compile. One profile each, so small differences are noise.
- `tests/issue-4523-type-rule-coverage.test.ts` failed on main in four tests: it pinned a list of 79 kinds by hand, and
  there are 98. The list is gone (the `Record` type already covers every kind), the totals are counted again.
