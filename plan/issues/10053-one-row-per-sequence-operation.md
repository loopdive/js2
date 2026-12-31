---
id: 10053
title: "One row per operation on strings and arrays: operands, types, effects, slots and backends in one table"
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
related: [4523, 4603, 6920, 8838, 9052, 9373, 9921]
---

# #10053 — One row per operation on strings and arrays

## Problem

An IR operation is described in up to nine places: its operands in `instruction-fields.ts`, its effects and its state
slots in two switches of `effects.ts`, what happens to each operand in `operand-fates.ts`, the backends that have it in
two lists of `backend-legality.ts`, its type rule in `verify.ts` or `vector-verification.ts`, whether it has a type rule
in `TYPE_RULE_STATUS`, and its slots once more in the verifier. #9373 did the operators of `binary` and `unary`. This is
the second of five groups.

The rules also had gaps: they compared Wasm types only, so a text or a dynamic value as the index of `vec.get`, or as the
address of `memory.load`, passed the verifier.

## Implementation Plan

1. `src/ir/core/operations/operation.ts`: what a row holds. Rows are plain data (no function, `Set` or `Map`), so that
   they can go to another thread. The mapped type `Operation<K>` takes the operands, buffers and slots from the
   declaration of the instruction, so a missing or a wrong name does not compile.
2. Rows for `string.*` (`strings.ts`), `vec.*`, `buffer.*` and `memory.*` (`arrays.ts`), `forof.vec` and `forof.string`
   (`sequence-loops.ts`): 24 operations.
3. The readers ask the row first and keep their switch for the other groups: `ownEffectsOf`, `stateSlotsOf`,
   `operandUses`, the lists for linear memory and Porffor, `operandFields`. Names, signatures and the order of the kinds
   stay, so the number columns (`src/ir/packed`) are not touched.
4. `operation-verification.ts` checks an instruction against its row. What no row can say stays a rule of its own: the
   element of an array, the proof of a counted repetition.
5. `builder.ts`: `produce` emits an instruction with a result; ten methods had the same lines.

**Quality:** a new operation on strings or arrays is one row, and no reader keeps a list of these kinds.
**Correctness:** the 805 programs of `scripts/prepared-byte-identity.mts` stay the same byte for byte.

## The other groups

| Group | Operations | Lines in the tables today |
| --- | --- | --- |
| 3 | `dyn.*`, `box`, `unbox`, `tag.test`, `coerce.*` | 490 |
| 4 | `object.*`, `class.*`, `closure.*`, `refcell.*`, `fnctor.*`, `global.*`, `slot.*`, `extern.*` | 335 |
| 5 | calls, control flow, iterators, generators, async | 300 |

Counted without comments at 75e15c83f1, without the builder (1,370 lines) and without `implicitSupportRequirement`, which
goes with #8896. Estimate for all five groups together: 700 to 1,000 lines less, most of them in group 3 and the builder.
After group 5 the switches of the readers and `TYPE_RULE_STATUS` are gone.

**What else can come from a row**

| Fact | Decision |
| --- | --- |
| Operands, buffers, slots, effects, ownership, backends, types | in the row |
| Printing (`src/ir/text`) | reads the operands of the row already |
| Reads and writes in the number columns | come from `ownEffectsOf`, and so from the row |
| `Part.isLoop`, `isJump` and similar flags of `fixed-parts.ts` | from the row, in a pull request after this one |
| Builder methods | stay methods, because most add an allocation site or a check; `produce` takes the common part |
| Constant folding | stays: it computes with values, and its tables are complete (#9373) |
| Lowering | stays: it says what an operation becomes, not what it is |

**No code generator.** Types derived from the declarations already make a missing part a compile error. A generator would
add a build step and generated files to save lines that the readers no longer have.

## Results (2026-12-27, on top of #9747)

- 805 of 805 programs give the same bytes, or the same refusal, as before, in the same time (26.8 s and 26.5 s, best of 2).
- 1,617 sample instructions of the 24 kinds, with right and with wrong types, against the state before: effects, slots and
  the answers of all four backends are the same.
- The verifier accepts nothing that it refused. It now also refuses a text, a dynamic value or an array where a number has
  to be, and a wrong result of `memory.grow`. Messages read `<operation> <operand> must be <type>, got <type>` everywhere.
- Two answers of `operandUses` changed: the index of `vec.get` and `vec.set` is listed (`read`), and the index of
  `string.char_at` is `read` instead of `carried`. Both are numbers, which no analysis of ownership follows.
- Per instruction, 16,000 of them: type check 22.6 ms instead of 18.2 to 21.7; ownership 2.3 instead of 6.2; effects 2.4
  instead of 1.2 to 1.5.
- Still not checked, as before: that the operands of the text operations are texts, and the result of `memory.load`.
- The allocation evidence (#6920) had been the source for three rows of `operandUses`. The rows are the source now. After
  #8896 its last reader, `encoding.ts`, asked only for kinds that it does nothing with anyway, so `effect-rules.ts` is gone.
- After the merge of #8896 and #9747 at 4ad5cc8e44: 107 lines less in `src/`, comments and the shared part included.

## Review (fresh context, 2026-12-27)

Effects, slots, the order of operands and kinds, and the layers held. Fixed: a `string.repeat` without a result type was
accepted; `buffers: []` and a missing slot compiled, so both are objects with a key per field now; the test took its
expectations from the rows, so it has tables of its own, and finds 16 of 16 rows made wrong on purpose; one place asks the
rows for all backends; stale comments; the cost per instruction; names. Rebutted: `copied` has one user, but without it a
fill would count as a read of memory.
