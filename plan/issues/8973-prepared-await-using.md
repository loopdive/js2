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
| 9 | a read before the declaration (TDZ), which aborts for `let` and `const` alike |
| 5 | the top level of a module, whose statements are lowered in separate functions; `using` is refused there too |
| 1 | a name that shadows another (#8532) |
| 1 | `eval("await using x = null;")` in an async function: the text is not known as a SyntaxError |
| 3 | `AsyncDisposableStack`, which the realm does not hold yet |

`isUsingDeclarationList` lost its last user and is gone. #8763 (a `using` that never disposes) is done with this: its
statements are #8591, `await using` is here.
