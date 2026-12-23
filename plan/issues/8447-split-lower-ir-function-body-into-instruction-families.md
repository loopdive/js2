---
id: 8447
title: "IR path: lowerIrFunctionBody hands its instruction arms to family modules"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8181]
related: [3518, 2953, 4070]
---

# IR path: `lowerIrFunctionBody` hands its instruction arms to family modules

Step 5b of [#8177](./8177-ir-path-modularization.md). No behaviour change.

## Problem

Measured on main 999d8932 (2026-12-22), with the TypeScript AST:

| Unit | Lines |
| --- | --- |
| `src/ir/lower-generic.ts` | 4,326 |
| `lowerIrFunctionBody` | 3,454 |
| its inner closure `emitInstrTree` | 2,393 |

`emitInstrTree` is one `switch (instr.kind)` with 97 case labels and a default. Every arm reads the enclosing
function's state through closure capture (the emitter, the resolver, use counts, scratch-local allocators), so no
arm can be read, tested or moved on its own. The function is eleven times the 300-line function budget.

## Implementation Plan

**Where the code goes.** `src/ir/lowering/`, next to `string-operations.ts`, which already lowers the `string.*`
arms from outside the function. The new modules take its signature, `(instr, ctx, out)`, and its way of naming the
kinds a module owns (`Extract<IrInstr, …>`).

**What is reused, and what duplicate goes.** The arms move verbatim; each family function starts with one
destructuring of the context, so the moved text reads the same names as before. Three duplicates are folded first,
in `lower-generic.ts`, so they do not spread over modules:

- the `if` arm and the loop arm each carried a private copy of `emitBufferAsStatements`: both now call it;
- `requirePreparedGeneratorProvider` and `requirePreparedStringProvider` had the same body: one
  `requirePreparedProvider`;
- two arms (`await`, `async.throw`) allocated an externref scratch local inline and wrote a `let` of the enclosing
  function: one `lazyExternrefScratch(name)` makes both allocators. After that no arm writes enclosing state.

**The context.** `src/ir/lowering/body-context.ts` declares `IrBodyLoweringContext<S>`: the 24 names the moved arms
read. `lowerIrFunctionBody` builds it once. `emitStringOperation` takes the same object; its separate two-field
context object is gone.

**Families** (the kinds stay as case labels in the dispatch switch, so its `never` default still proves totality;
a family `switch` proves its own with `unhandledInstruction(instr: never, …)`):

| Module | Kinds | Function |
| --- | --- | --- |
| `dynamic-value-instructions.ts` | 9 of `dyn.*` | `emitDynamicValueInstr` |
| `dynamic-object-instructions.ts` | 10 of `dyn.*` | `emitDynamicObjectInstr` |
| `object-instructions.ts` | `object.*`, `class.*`, `fnctor.*` | `emitObjectInstr` |
| `closure-instructions.ts` | `closure.*`, `refcell.*` | `emitClosureInstr` |
| `boxing-instructions.ts` | `box`, `unbox`, `tag.test`, `coerce.to_externref` | `emitBoxingInstr` |
| `extern-instructions.ts` | `extern.*` | `emitExternInstr` |
| `vec-instructions.ts` | `vec.*` | `emitVecInstr` |
| `generator-instructions.ts` | `gen.push`, `gen.epilogue`, `gen.yieldStar`, `gen.setReturn` | `emitGeneratorInstr` |
| `async-instructions.ts` | `async.return`, `async.throw`, `await` | `emitAsyncInstr` |
| `call-instructions.ts` | `call` | `emitCallInstr` |
| `intrinsic-instructions.ts` | `intrinsic` | `emitIntrinsicInstr` |
| `binary-instructions.ts` | `binary` | `emitBinaryInstr` |
| `for-of-instructions.ts` | `forof.vec`, `forof.iter`, `forof.string` | one function per kind |
| `control-flow-instructions.ts` | `if`, `if.stmt`, `switch`, `while.loop` with `for.loop` | one function per arm |

A large arm gets its own function; the small arms of one family share a function with a `switch`.

**Helpers that the families need** leave `lower-generic.ts` too, because a family module must not import the module
that imports it: `lowerIrTypeToValType`, `memberValType`, `describeShape` → `value-types.ts`; `collectIrUses`,
`collectForOfBodyUses`, `bufferHasBrLabel` → `buffer-walks.ts`; helpers with one user move with it
(`jsBitwiseToI32`, `emitJsToInt32`, `rejectedAwaitThrow`, `emitPreparedIntrinsic`). `src/ir/lower.ts` keeps
exporting the three public ones.

**Acceptance criteria.**

- Correctness: byte-identical output of all 805 Prepared proving programs and all 813 ordinary-pipeline programs
  against main 999d8932.
- Quality: `emitInstrTree` and every new function are under 300 lines; no family module imports
  `lower-generic.ts`; every family `switch` is total at compile time; no budget grant.
- Gates: the `pushRaw` ratchet (#2953) keeps counting the call sites that move, and cannot be used to add one.

## Result

| Unit | Before | After |
| --- | --- | --- |
| `src/ir/lower-generic.ts` | 4,326 | 1,557 |
| `lowerIrFunctionBody` | 3,454 | 1,367 |
| `emitInstrTree` | 2,393 | 271 |
| largest new function (`emitObjectInstr`) | | 284 |

17 new files under `src/ir/lowering/`: 14 family modules, `value-types.ts`, `buffer-walks.ts`, `body-context.ts`.

**Checks run on the final tree** (2026-12-22, base main 999d8932):

- `scripts/prepared-byte-identity.mts`: 805 of 805 lines equal (748 compiled, 29 refused, 28 threw, the same on
  both sides).
- Ordinary pipeline, same programs plus eight: 813 of 813 lines equal.
- Typecheck, lint, format and all 30 source gates pass without a grant.
- 90 test files that touch lowering or are pinned by the queue (1,318 cases): the 19 failing cases, in 6 files, fail
  the same way on the base commit.

**The `pushRaw` gate.** `scripts/check-pushraw.mjs` watched five fixed files, so the calls that moved would have
left its view. It now also scans every module under `src/ir/lowering/`, read from the directory, so a new module
cannot stay outside. One tolerance is new: an untagged call may move between `lower-generic.ts` and those modules
when the whole call expression is unchanged and its old site is gone. A call that stays and only gains a tag frees
no credit; a removal outside that group frees none either. The baseline file is unchanged.

**What is left** of `lowerIrFunctionBody` (1,367 lines): about 900 lines of analysis before emission (use counts,
lexical regions, the emission schedule, local allocation, scratch helpers) and the block emission after it. That is
a different split, by phase instead of by instruction family, and gets its own issue.

**How it was done.** Scripted stages, so the split can be regenerated on a newer main: the preparation edits; a
codemod that lifts the chosen arms into top-level functions (free names resolved with the type checker, checked
against the context interface in both directions); the declaration mover built for #8182; the comment fixes.
Scripts: project files `ir-review/step5b/`.

## Adversarial review

A fresh-context reviewer got the diff and this plan (2026-12-22). It confirmed the move with its own token-stream
comparison (66 moved and 21 remaining arms identical; the only differences were the two scratch allocations), no
lost or doubled arm, no import cycle, and unchanged allocation timing. It found no blocker and these points, all
worked in:

| Finding | Resolution |
| --- | --- |
| Buffer emitter existed three times; 6 context fields existed only for the copies | folded; context 28 → 24 fields |
| Relocation rule of the `pushRaw` gate matched on the first line only and gave credit for a call that gained a tag | matches the whole call; no credit for tagging; tests for both |
| A new module under `src/ir/lowering/` was invisible to the gate | list read from the directory, recursively; test |
| Baseline file rewritten | not needed any more; unchanged |
| `emitInstrTree` still 311 lines | `intrinsic` arm moved; 271 |
| Twin scratch allocators and twin provider guards | one factory, one guard |
| Moved comments that named the old place | rewritten (6 places, 2 of them in `src/codegen/`) |
| `fnctor.*` grouped with closures, `extern.*` under "call" | `fnctor.*` → objects; `extern-instructions.ts` split from `call` |
| Headers omitted kinds; rows in `compiler-boundaries.json` shared one description | headers list the kinds; three rows described on their own |
| Numbers | re-measured above |

Rebutted: `describeShape` stays in `value-types.ts` because `lowerIrTypeToValType` there calls it too. Left as is:
the family type aliases are private where `string-operations.ts` exports its one, since nothing outside reads them.
