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
  are closures over three shared sets and a map, so none of them can be read or tested alone.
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
| `collectWrites(region, candidates)` | records every later write, removes what a pattern or a loop head writes |
| `isI32SafeExpr(expr, proven, checked)` | is the value already a signed int32 |
| `isI32SafeWrite(write, proven, checked)` | one write: initializer, assignment or compound |
| `collectI32CoercedLocals` | calls the phases, then removes names until the set is stable |

- **Reuses** `isFunctionScopeBoundary` instead of the three inline copies; `directlyWrittenIdentifier` and
  `identifierWritesOf` (`src/shared/binding-writes.ts`) instead of an own walk over assignments, updates, patterns
  and loop heads; `fitsInt32` (`src/ir/analysis/counter-bounds.ts`) instead of the written-out range.
- **Removes**: the `disqualified` set (a disqualified name leaves the candidate map at once; nothing reads it
  between), the own walk over assignment targets, the three branches that cannot be taken, the two operator chains
  (now `INT32_RESULT_OPERATORS` and `INT32_COMPOUND_OPERATORS`), and the depth limit of 64 in `isI32SafeExpr`: since
  #1236 the function recurses only through wrappers and unary `+` / `~`, so its depth is the depth of the syntax
  tree, like every other walk here.
- **Fixes** the two missed writes by taking the writes of a pattern and of a loop head from `identifierWritesOf`,
  which already handles a default, a spread and a type-only wrapper at every level. This can only remove a name
  from the result.
- **One intended widening:** without the depth limit, a value wrapped more than 64 times (`((…(1)…))`) is promoted
  like the same value wrapped 63 times.

Left alone: `src/ir/analysis/i32-slots.ts` has a fourth copy of the nested-function test (`isFunctionLikeNode`).
Three open PRs change that file (8461, 8464, 8683), so it is not touched here.

### Acceptance criteria

- Correctness: the three programs above return what JavaScript returns, on both pipelines.
- No regression: for every function of a large corpus the old and the new analysis return the same set, apart from
  the two fixed cases. Emitted bytes of both pipelines are equal to main on the proving corpus.
- Code quality: no function of the file is longer than 45 lines; no copy of the nested-function test or of the
  write enumeration; no size-budget grant.

## Result

| | main | this change |
| --- | --- | --- |
| `i32-coerced-locals.ts` | 439 lines | 260 lines |
| `collectI32CoercedLocals` | 371 lines | 21 lines |
| longest function in the file | 371 lines | 34 lines (`isI32SafeExpr`) |

## Checks

All on the final tree, 2026-12-23, against main 0e7217ba0 (main's file swapped in and out of the same worktree).

- **Old against new analysis, per function.** A script calls both versions for every function of 9,184 source files
  (`src`, `tests`, Acorn, the TypeScript compiler bundle): 139,428 functions, 558 with a non-empty result, 1,650
  promoted names, **0 differences**. Again with a `CheckedBounds` for each of 4,566 loops: 0 differences. On 117
  hand-written edge functions (21 mine, 96 the reviewer's) 25 differ: 22 by a name the new version drops (variants
  of the two fixes) and 3 by the widening above (more than 64 wrappers).
- **Emitted bytes, Prepared path** (`scripts/prepared-byte-identity.mts`): 805 programs, all lines equal (761 bytes,
  43 refused, 1 threw, on both sides).
- **Emitted bytes, ordinary pipeline** (proving programs and benchmark suites, standalone and linear): 813 lines,
  all equal (804 bytes, 9 refused).
- **Tests.** New `tests/issue-8854-i32-local-destructuring-writes.test.ts`: 12 direct cases of the analysis and 16
  compiled programs on both pipelines; the four fixed programs fail on main. 14 test files that name this
  analysis: 751 cases, 745 pass, 6 fail. The same 6 fail with main's file (`tests/issue-1120.test.ts`,
  `issue-1236`, `issue-2789`, compared per case).
- Typecheck, lint, format and the source gates pass without a grant.

## Adversarial review

A reviewer with fresh context got the commit and this plan, not the conclusion, and was asked to prove the change
is not good. Verdict: no regression and nothing less sound than before; the two fixes are real. Eight findings:

| Finding | Outcome |
| --- | --- |
| `collectWrites` and `dropDestructured` re-write `identifierWritesOf` by hand, which already has neither bug | Fixed: the shared functions are used, `dropDestructured` is gone (file 304 → 260 lines). |
| Type-only wrappers on a pattern target (`[a!] = o`, `{ p: a as any } = o`) still promoted | Fixed by the same change; pinned in the test. |
| Stale comments (a function that no longer exists, "extracted verbatim", the fixpoint explained twice) | Fixed. |
| Left-over duplication: the loop-counter test twice, two update arms that differ by a constant, the int32 range written out | Fixed (`isCounterRead`, `STEP_AS_COMPOUND`, `fitsInt32`). |
| The wrapper test in `isI32SafeExpr` could be `skipTransparentExpressions` | Rebutted: that would also admit `satisfies` as a value and so change which locals are promoted. Not part of this change. |
| The depth limit is a defensive branch | Fixed: removed; the widening is stated above and pinned in the test. |
| Wrong figures in this file | Fixed. |
| Tests: nothing calls the analysis directly; fixed sibling shapes untested | Fixed: 12 direct cases, more programs. |

Found by the reviewer, on main as well and not part of this change: some destructuring writes are dropped by
codegen altogether, on both pipelines, so the local keeps its old value even in an f64 slot: `[(a)] = [7]`,
`[a!] = [7]`, `({ p: a! } = { p: 7 })`, `({ p: (a) = 0 } = { p: 7 })`, `for (a! of [3, 7]) {}`, `[...[a]] = [7]`.
Not filed yet. The int32-literal rule also exists in `src/ir/analysis/i32-slots.ts` (`i32LiteralValue`); that file
is changed by open PRs.
