---
id: 10109
title: "Playground: an example with decorators"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: high
reasoning_effort: low
task_type: feature
area: website
language_feature: decorators
goal: maintainability
sprint: current
related: [9877]
---

# #10109 — Playground: an example with decorators

## Problem

js2 compiles the standard decorators, but no example of the playground shows it.

## Implementation Plan

- `website/playground/examples/js/decorators.ts`: `@memoize` and `@log("…")` on methods, `@clamp(0, 11)` on a setter,
  `@doubled` on a field, `@register` on classes. It opens with `?example=js/decorators.ts`.
- One entry in `EXAMPLE_GROUPS` (`examples.ts`).
- `tests/playground-full.test.ts` compiles it as the playground does and compares every line it prints, on both
  backends.

Not shown, because the compiler refuses them: decorated `accessor` fields, `context.addInitializer`,
`context.metadata` and `context.access`.

## Result

Both backends print what Node.js prints for the same program with its decorators lowered by esbuild.
