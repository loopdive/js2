---
id: 9398
title: "Split from-ast.ts, topic 2: options, context and result types move to lowering/ast-context.ts"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ir
language_feature: compiler-internals
goal: maintainability
parent: 7942
related: [7942, 9286]
origin: "Project lead, 2026-12-25: cleanup steps chosen on a decision card"
---

# #9398: The lowering's context types leave from-ast.ts

Second slice of #7942 for `src/ir/from-ast.ts` (16,081 lines on main at the start). Nearly every helper in that file
takes `LowerCtx`, which the file did not export, so none of them could move to a module of its own. This slice removes
that obstacle, which makes it the one to do before further topics.

## Implementation Plan

1. `src/ir/lowering/ast-context.ts`, next to `source-sites.ts`, gets `AstToIrOptions`, `LoweredFunctionResult`,
   `ObjectEnvironment` and `LowerCtx`. The module holds types only.
2. `LowerCtx` repeated 24 fields of `AstToIrOptions` with the same type and often a second copy of the comment. It takes
   them with `Pick<AstToIrOptions, …>`; the comment on the option is the one that stays.
3. `ScopeBinding` stays in `from-ast.ts` for now: open pull requests change it. The new module takes it as a type-only
   import, as 17 other modules do.
4. `from-ast.ts` re-exports `AstToIrOptions` and `LoweredFunctionResult`, because open pull requests change the import
   lines of the files that use them.

## Acceptance

- The JavaScript of `from-ast.ts` is the same as on main, so every compiled program is.
- No open pull request gets a new conflict.
- Quality: one topic in the new module, no field declared twice.

## Result

- `from-ast.ts` goes from 16,081 to 15,634 lines; the new module has 451, of which the 24 repeated fields are gone.
- TypeScript turns the old and the new `from-ast.ts` into the same JavaScript, except for three trailing commas inside
  import lists; the new module becomes an empty file.
