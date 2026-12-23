---
id: 8854
title: "i32 local promotion: one function per phase, and two destructuring writes it missed"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
related: [1120, 1236, 7394, 7411, 8836]
---

# i32 local promotion: one function per phase, and two destructuring writes it missed

Clean-up from the line census of 2026-12-23. `collectI32CoercedLocals` decides which `let` / `const` locals get an
i32 slot instead of an f64 slot. Both pipelines ask it (`src/ir/analysis/i32-slots.ts`,
`src/ir/numeric/i32-pure-bitwise.ts`, `src/codegen/function-body.ts`).

## Problem

Measured on main fb4884f5f (2026-12-23):

- `collectI32CoercedLocals` (`src/ir/analysis/i32-coerced-locals.ts`) is one function of 371 lines. Its five phases
  are closures over six shared sets, so none of them can be read or tested alone.
- The test "is this node a nested function" is written out three times in it. `isFunctionScopeBoundary`
  (`src/ir/analysis/ast-scope.ts`) is the same test.
- Its comments contradict its code: the list above `isI32SafeExpr` says `+`, `-`, `*` are safe, the code rejects
  them since #1236.
- It has branches that cannot be taken: `node !== decl` in three walks that start below `decl`, a loop guard
  (`safety`) on a loop that removes one name per round, and `if (+ - *) return false; return false;`.
- Two writes are not seen, so the local keeps an i32 slot although any number can be stored:

  | Program (returns `a`) | JavaScript | main, both pipelines |
  | --- | --- | --- |
  | `let a = 0; ({ p: a = 0 } = { p: 1.5 })` | 1.5 | 1 |
  | `let a = 0; ({ p: a = 0 } = { p: 3000000000 })` | 3000000000 | 2147483647 |
  | `let a = 0; for ((a) of [1.5, 2.5]) {}` | 2.5 | emitted Wasm fails validation |

  Cause: the walk over an assignment target handled a default (`x = 0`) only as an array element, and the loop head
  only as a bare identifier or a pattern.

No open pull request touches the file (file lists of the open non-draft PRs, GitHub API, 2026-12-23 13:02Z).
`ast-scope.ts` is only imported, not changed.

## Implementation Plan

Target structure, all in `src/ir/analysis/i32-coerced-locals.ts` (one concern, one file; nothing new is exported):

| Function | Phase |
| --- | --- |
| `collectCandidates(decl, region)` | the `let` / `const` statement variables, without shadowed names |
| `dropCaptured(region, candidates)` | removes what a nested function reads or writes |
| `collectWrites(region, candidates)` | records every later write, removes what destructuring or a loop head writes |
| `dropDestructured(target, candidates)` | one recursive walk over an assignment target |
| `isI32SafeExpr(expr, proven, checked)` | is the value already a signed int32 |
| `isI32SafeWrite(write, proven, checked)` | one write: initializer, assignment or compound |
| `collectI32CoercedLocals` | calls the phases, then removes names until the set is stable |

- **Reuses** `isFunctionScopeBoundary` instead of the three inline copies.
- **Removes**: the `disqualified` set (a disqualified name leaves the candidate map at once; nothing reads it
  between), the `shadowedNames` / `candidates` closures, the three branches that cannot be taken, the two operator
  chains (now `INT32_RESULT_OPERATORS` and `INT32_COMPOUND_OPERATORS`).
- **Fixes** the two missed writes by making `dropDestructured` one walk in which a default, a spread and a
  parenthesis are handled wherever they occur, and by sending every loop head that is not a declaration through it.
  Both changes can only remove a name from the result.

Left alone: `src/ir/analysis/i32-slots.ts` has a fourth copy of the nested-function test (`isFunctionLikeNode`).
Three open PRs change that file (8461, 8464, 8683), so it is not touched here.

### Acceptance criteria

- Correctness: the three programs above return what JavaScript returns, on both pipelines.
- No regression: for every function of a large corpus the old and the new analysis return the same set, apart from
  the two fixed cases. Emitted bytes of both pipelines are equal to main on the proving corpus.
- Code quality: no function of the file is longer than 45 lines; no copy of the nested-function test; no size-budget
  grant.

## Result

| | main | this change |
| --- | --- | --- |
| `i32-coerced-locals.ts` | 439 lines | 304 lines |
| `collectI32CoercedLocals` | 371 lines | 21 lines |
| longest function in the file | 371 lines | 39 lines (`isI32SafeExpr`) |

## Checks

All on the final tree, 2026-12-23, against main 0e7217ba0 (the base file swapped in and out of the same worktree).

- **Old against new analysis, per function.** A script calls both versions for every function of 9,183 source files
  (`src`, `tests`, Acorn, the TypeScript compiler bundle): 139,426 functions, 558 with a non-empty result, 1,650
  promoted names, **0 differences**. Again with a `CheckedBounds` for each of 4,566 loops: 0 differences. On 21
  hand-written edge cases only the two fixed shapes differ (4 functions), each time by a name the new version drops.
- **Emitted bytes, Prepared path** (`scripts/prepared-byte-identity.mts`): 805 programs, all lines equal (761 bytes,
  43 refused, 1 threw, on both sides).
- **Emitted bytes, ordinary pipeline** (proving programs and benchmark suites, standalone and linear): 813 lines,
  all equal (804 bytes, 9 refused).
- **Tests.** New `tests/issue-8854-i32-local-destructuring-writes.test.ts`: 12 cases, both pipelines; the three
  fixed programs fail on main and pass here. 14 test files that name this analysis: 729 cases pass, 6 fail. The
  same 6 fail with main's file (`tests/issue-1120.test.ts`, `issue-1236`, `issue-2789`, compared per case).
- Typecheck, lint, format and the source gates pass without a grant.

## Adversarial review

@@REVIEW@@
