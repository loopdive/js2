---
id: 9063
title: "A computed require answers a promise since import() has a lowering"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: commonjs
goal: npm-library-support
related: [8815, 8894, 9021]
---

# #9063 — `require(name)` answers a promise

## Problem

The CommonJS loader (#8815) puts a function in the place of what it does not provide: `require` of a computed name,
`require.resolve`, `module.parent`, `__dirname`, `arguments` of the module. That function was
`return import("unsupported: …")`, because `import()` had no lowering on the Prepared path and so ended the program.
Since #8894 it has one, so `require("./" + name)` answers a promise and the program goes on with it: a wrong
answer without an error. Five rows of `tests/issue-8815-cjs-loader-graph.test.ts` fail on main for it.

## Implementation Plan

- `src/shared/unsupported-directive.ts` (new): the one spelling of "this function stands for something unsupported", a
  directive in the function's body, with its writer (`unsupportedBody`) and reader (`unsupportedReason`). It names the
  intent, where the old text relied on a feature being absent. An engine that does not know the directive throws.
- `abort-bodies.ts`: `refuseUnsupportedBody` refuses such a body with the reason, owned by the function. The policies
  `abort`, `throw` and `refuse` then treat it like any other refused body.
- `cjs-module-loader.ts` writes it. Nothing else changes.

Quality: one writer and one reader side by side; no new policy and no name the IR has to recognise.

Acceptance: `tests/issue-8815-cjs-loader-graph.test.ts` passes again.

## Result

The five rows pass. Their check that the generated text also ends uncaught in Node is gone: Node is no target of it,
and there the function throws an ordinary error.
