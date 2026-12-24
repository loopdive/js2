---
id: 8973
title: "`await using` on the Prepared path"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: statements
es_edition: ES2026
goal: ir-full-coverage
depends_on: [8591]
related: [8565, 8401, 8763]
assignee: "ttraenkler/await-using"
---

# #8973 — `await using` on the Prepared path

## Problem

`await using x = resource;` disposes of `resource` at the end of the block and awaits the disposal. #8591 built `using` and
refuses `await using` by name. Before it, sixteen files passed because the declaration was read as a `const` and
nothing noticed that no disposal ran; they are red on main since then (PR 8771, found by the lane after the merge).

Census on main be2e654e71 (2026-12-24, `prepared-census.mts`, real harness, standalone, the 209 files whose text has
`await using` and those of `statements/using`): of the 60 files of `statements/await-using` 1 passes, 56 stop at the refusal.

## Implementation Plan

The disposal has to await between two resources, which only the scope's own frame can. A `for await` has the same need
(`async/async-iteration.ts`), so the disposal takes its shape.

- `src/ir/async/async-disposal.ts` (new): DisposeResources (§ 9.5.4) in the frame: a loop over the scope's resources, the
  awaits, the pending error.
- `src/ir/dynamic/dynamic-disposal.ts`: stays the one place that opens a scope. It asks once for a scope's resource lists,
  and hands a scope with an `await using` to the new module.
- `src/ir/program/dynamic-dispose.ts`: the resource list is the one of `using` and `DisposableStack`; an async resource has two
  more fields. GetDisposeMethod is one reader of `@@dispose` or `@@asyncDispose` for both hints.
- `emitAwaited` of `from-ast.ts` moves beside `EmitAwait` as `awaitIn`, for both users.

Correctness: what is disposed, in which order and in which job equals node 25, for every way out of a scope. Quality: one
resource list, one place that opens scopes, no disposal logic in `from-ast.ts`.

## Result

The same 209 files on this branch: 60 more pass and none is lost.

| Files | main | branch |
| --- | ---: | ---: |
| `statements/await-using` (without `syntax`) | 1 | 48 |
| `statements/await-using/syntax` | 4 | 7 |
| `for-of/head-await-using-*` | 0 | 2 |
| `staging/explicit-resource-management` | 0 | 8 |
| `statements/using` | 37 | 37 |

What is left of `await using`:

| Files | Why |
| --- | --- |
| 9 | a read before the declaration (TDZ) stops at the run-time abort, for `using` too; `let` and `const` throw since #8477 and #8925, whose entry cells leave resource lists out |
| 5 | the top level of a module, whose statements are lowered in separate functions; `using` is refused there too |
| 1 | a name that shadows another: refused for `using` too, `const` can do it |
| 1 | `eval("await using x = null;")` in an async function: the text is not known as a SyntaxError |
| 3 | `AsyncDisposableStack`, which the realm does not hold yet |

The first two rows want resource lists among the entry's lexical names. PR 8835 rewrites those lines, so that follows it.
The eight rows of `tests/issue-8591.test.ts` that expect the refusal of a shadowing `const` are red on main for the same
reason.

`isUsingDeclarationList` lost its last user and is gone. #8763 (a `using` that never disposes) is done with this: its
statements are #8591, `await using` is here.

## Review

A reader with fresh context ran about 120 programs against node 25 on 777603b112 and found no wrong answer in a valid one.

| Finding | Answer |
| --- | --- |
| In a sync generator an `await using` yielded the disposer's answer to the caller | fixed: a SyntaxError where `await` is one (`early-errors/misplaced-await.ts`, out of `node-checks.ts`), and only a frame that awaits opens such a scope |
| The reasons for the TDZ and shadowing files were wrong | corrected above |
| `either` and the frame's flags were written twice | `src/ir/async/frame-steps.ts` holds them for both modules |
| The two forms of DisposeResources do not name each other; `awaitOwed` compared flags by size; the scope's lists were read twice | fixed |
| A stale comment and a second predicate in `prepared-class-refusals.ts` | fixed |
