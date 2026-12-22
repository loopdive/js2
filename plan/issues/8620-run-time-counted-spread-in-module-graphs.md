---
id: 8620
title: "A spread argument counted at run time in a call of a module's function on the Prepared path"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: spread
goal: ir-full-coverage
related: [8093, 8162, 8532]
---

# #8620 -- A spread argument counted at run time in module graphs

## Problem

A call whose arguments are counted at run time goes through the function's value (#8532). In a module graph that value is
missing in two cases:

| Call | Result |
| --- | --- |
| `import * as ns from "./m.js"; ns.f(...xs)` | refused: "ns.f() has no direct-call plan" |
| `f(...xs)`, where `f`'s module imports another one, or runs no top-level code | abort: "direct call to "f" has no exact AST-site plan" |

An imported `f(...xs)` works where the exporting module is a leaf with top-level code, and so does every literal spread.

## Direction

- `declarationsReadAsValues` (`function-declaration-values.ts`) gives homes to leaf modules alone. A hoisted function can
  be initialized before any module's code runs, so a home in every module is possible; its export joins must still agree.
- A namespace member's call reads `resolveNamespaceExport` as its callee. It passes the namespace object as `this`,
  which does not exist yet (#8162), so a callee that reads `this` stays refused.
