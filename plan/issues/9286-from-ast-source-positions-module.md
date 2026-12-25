---
id: 9286
title: "Split from-ast.ts, topic 1: source positions move to lowering/source-sites.ts"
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
related: [7942, 9194, 9283, 9284, 9285]
origin: "Project lead, 2026-12-25: cleanup steps chosen on a decision card"
---

# #9286: Source positions leave from-ast.ts

First slice of #7942 for `src/ir/from-ast.ts` (16,492 lines on main 214fdac77a). About 35 open pull requests change the
file, so the slices go by topic, first the ones that none of them touches.

## Implementation Plan

1. `src/ir/lowering/source-sites.ts`, next to `lowering-trace.ts`, gets everything that decides which source position an
   emitted instruction has: the projection types, `FrontendSourceScope`, the `with…Site` wrappers, `entersSourceSite`,
   `nestedSourceScope`, `recordSourceMapDerived`, `terminateImplicitSourceReturn` and `sourceMapResult`.
2. It imports nothing from `from-ast.ts`. `entersSourceSite` takes the lowering context as a type parameter, so that
   `LowerCtx` stays where it is.
3. `from-ast.ts` re-exports the two types its importers use, because open pull requests change those import lines.
4. `lowerEntryParameterBindings` calls the existing `scaffoldBinding` instead of a copy of it.
5. The opening comment of `from-ast.ts` described the first number-only version; it says what the file does now.

## Acceptance

- The 805 proving programs keep their bytes, and the source map tests give the same result as on main.
- No open pull request gets a new conflict.
- Quality: one topic in the new module, no duplicate helper, no import back to `from-ast.ts`.

## Result

- `from-ast.ts` goes from 16,492 to 16,125 lines; the new module has 369. Five imports that were unused before went too.
- All 805 proving programs give the same output on main and here. The source map tests give the same result as on main:
  384 rows pass, and the same 8 fail (`issue-3525-source-map-{builder-scopes,frontend-origins,safe-passes}`).
- Merged with each of the open pull requests that change tests or code, none gets a new conflict.

Left for later, because open pull requests change lines beside it: the check `cx.sourceMap && …active.get(cx.builder) !== x`
stands 89 times in `from-ast.ts`; `entersSourceSite` is the shared form.
