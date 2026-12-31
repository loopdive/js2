---
id: 9382
title: "IR: a local variable is a number or boolean only where TypeScript says so"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: variables
es_edition: multi
goal: ir-full-coverage
related: [4218, 4410, 8941, 9018, 9065, 2782, 2790, 3765]
assignee: "ttraenkler/claude-typescript"
origin: "Project lead, 2026-12-25: drop the `typescript` dependency, in five steps. This is the first."
---

# #9382 — local variables know their own type

## Problem

The Prepared path keeps a number or a boolean in a local without a box only where TypeScript's checker types the local as
one. It asks twice: `numericLocalScalarForDecl` in `src/ir/prepared-program/program-source-units.ts`, and
`proveUnboxedNumberLocal` in `src/ir/from-ast.ts`. The rule comes from the legacy pipeline (#2782, #2790), whose lowering
coerces an `any` where a scalar is expected, so that an `f64` may stand for any value.

Measured on 2026-12-25, main `f57984a02`, with a checker that answers `any` for everything the source does not annotate:
8 small programs, 5 run. The other three (a sieve, closures in an array, a string that grows) stop at these two
questions, found by bisecting which of the checker's answers were hidden. Their counters get a box, and an element read
at a boxed index has no lowering for an array of numbers.

The Prepared path never coerces an `any` that way: what it cannot type is a dynamic value. So the IR type of the value a
local starts with is the proof. Most stores of another type already make the local dynamic
(`src/ir/dynamic/source-dynamic-locals.ts`), where TypeScript has a type for the first value. Checked before the change, with a log at the place: no disagreement between the
IR type and TypeScript's in the 805 programs of `scripts/prepared-byte-identity.mts` and in the 104 such locals of Acorn. Where
they differ, TypeScript has no answer: `true + 5` is an error for it, and a number in JavaScript.

## Implementation Plan

| Step | Where |
|---|---|
| The proof is an option of the lowering that only a pipeline that coerces has to give | `AstToIrOptions.scalarLocalProof`, replaces `numericLocalScalarForDecl` |
| The checker's proof moves to the only pipeline that needs it | `src/legacy/ir-bridge/scalar-local-proof.ts` (new), given by `integration.ts` and `linear-integration.ts` |
| The Prepared path gives none | `src/ir/prepared-program/program-source-units.ts` |
| A local whose first value has no type for TypeScript asks its stores again, with the type the lowering found | `localStoresOther`, answered by `storeRetypes` of `source-dynamic-locals.ts` |
| `classifyPrimitiveProof` goes to the module that has its type | `src/ir/analysis/operand-admissibility.ts` |

Removed: `isProvablyBoolean`, a second spelling of `classifyPrimitiveProof(type) === "boolean"`, and the box around
every unproven local on the Prepared path (#8941): only one that later takes a value of another type needs it.

### Acceptance criteria

- The same bytes for the 805 programs, and no change of the legacy pipeline on those it was compared on.
- The 8 programs run with TypeScript's inferred types hidden.
- Code quality: `from-ast.ts` asks no checker about the type of a local for its storage, and does not grow.

## Result

- All 8 programs run with the inferred types hidden, as fast as with them.
- 805 of 805 programs of `scripts/prepared-byte-identity.mts` have the bytes of the base.
- The same programs with the inferred types hidden: 776 compile, as many as with them. In 771 of these every function
  runs, in 5 one is replaced by an abort.
- `tests/issue-9382-own-local-types.test.ts` runs 12 programs on both backends with the types hidden. On the base, 9 of its 33
  rows fail.
- The legacy pipeline (`ir: false`) ends the same way for 537 of those programs, two thirds of them: 534 with the same bytes,
  3 with the same error.
- Before the last fix below, 268 test262 files that passed before, chosen at random without Temporal, Intl and staging: 267 pass, one needs a newer
  Node than the 22 it ran on.
- A review with fresh context found a defect, fixed here with a test: `let z = true + 5; z = "text"` compiled before, by
  way of the box, and no longer did, nor did `z = a && b` over values without a type. 126 small programs from that review answer as on the base, one that stopped there
  now runs.

- After the merge with #9534 (names in a pattern are locals), such a name asks its stores in the same way.

## Not done

- The other places that ask TypeScript about a program without annotations. The five programs with an abort name three:
  the result of a function that is returned as a number or boolean, whether a program makes function values, and a call of
  a name that is not declared.
- `source-dynamic-locals.ts` still asks for the type of an initializer (`let s = "1"; s++`). For a literal the syntax
  answers; that belongs to the program without a checker, the next step.
