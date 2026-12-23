---
id: 8454
title: "IR path: IrFunctionBuilder allocates values through one helper"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8181]
related: [8447]
---

# IR path: `IrFunctionBuilder` allocates values through one helper

Step 5c of [#8177](./8177-ir-path-modularization.md). No behaviour change.

## Problem

Measured on main cf1d8e88 (2026-12-22), with the TypeScript AST: `IrFunctionBuilder` (`src/ir/builder.ts`) is one
class of 2,212 lines with 119 methods, a constructor and 13 fields. Only the constructor is over 40 lines; about 500 lines are doc
comments. The class is long because the builder API is wide, not because methods are tangled.

What does repeat: 70 places allocate a value id and register its type by hand, and 61 `emit…` methods end in the same
four statements (`allocator.fresh()`, `valueTypes.set`, `pushInstr`, `return result`).

## Decision: fold, do not split

Splitting the class into family modules would change its callers: `grep -o 'builder\.emit[A-Za-z0-9]*('` finds 1,081
calls under `src/`, 509 of them in `from-ast.ts`, which 39 open PRs edit (GitHub API, file lists of the open PRs,
2026-12-22). The gain would be file length only. The split is
not done; if it is wanted later it belongs with the `from-ast.ts` split (#8182).

## Implementation Plan

- Module: `src/ir/builder.ts` only. No caller changes.
- New private helpers, next to `pushInstr`:
  - `freshValue(type)`: allocate an id and register its type;
  - `freshResult(resultType | null)`: the optional result of the six call-like instructions.
- Rewrite, by a codemod that accepts only the exact statement run, every `emit…` method that allocates, registers,
  pushes and returns: the first two statements become `const result = this.freshValue(type);`. The `pushInstr({ … })`
  call keeps its text, so property order and the type check of the literal are unchanged. A `const` that sat between
  the allocation and the registration (a pure type constructor in all 8 cases) moves in front.
- `addParam`, block arguments and `emitUnary` use `freshValue`; the six call-like methods use `freshResult`.
- Not taken: a `define(type, (result) => instr)` helper that would fold all four statements. TypeScript does not
  report an unknown or misspelled property in a literal returned from an unannotated callback, and with the annotation
  the lines wrap and the file gets longer than with three plain statements. It would also allocate a closure per
  instruction.
- Acceptance: one `allocator.fresh()` and one `valueTypes.set` left in the class; byte-identical output on both
  pipelines; no gate grant.

## Result

- `src/ir/builder.ts` 2,287 → 2,211 lines. The 70 hand-written allocation sites are gone: 61 `emit…` methods and 3
  other places use `freshValue`, 6 use `freshResult`.
- Base main cf1d8e88, 2026-12-22: `scripts/prepared-byte-identity.mts` 805 of 805 lines equal; ordinary pipeline 813
  of 813 lines equal.
- Typecheck, lint, format and the source gates pass without a grant.

## Adversarial review

A fresh-context reviewer got the diff and this plan (2026-12-22), on a first version that folded all four statements
into a callback helper. It paired all methods of the old and new class with the TypeScript AST: instruction literals
identical in all 70 changed methods, no validation `throw` moved across an allocation, signatures and comments kept.
Findings and what became of them:

| Finding | Resolution |
| --- | --- |
| The callback helper dropped excess-property checking on 61 instruction literals | helper dropped; `pushInstr({ … })` stays a direct call |
| It also moved `allocId(…)` in front of the value allocation in 16 methods (visible on one error path) | no longer moved |
| The doc comment of `pushInstr` had ended up on a helper | helpers sit above it, each with its own doc |
| Six identical optional-result lines | `freshResult` |
| Three figures in this file did not reproduce | corrected, with their commands |
