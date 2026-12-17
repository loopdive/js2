---
id: 8101
title: "Standalone value adapter: a native SyntaxError rejection reaches JS as a plain Error"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: s
feasibility: medium
task_type: bug
area: runtime
language_feature: promises
goal: architecture
sprint: current
parent: 8057
related: [2929, 8089]
---

# #8101 — Standalone rejection value loses its error kind at the JS boundary

Found by [#8089](./8089-default-target-standalone.md) when `tests/issue-2929-async-eval-exception.test.ts`
moved to the standalone target (2026-12-17, branch `claude/8089-default-standalone`).

```ts
async function f(p: any = eval("var arguments")): Promise<void> {}
export function run(): any { return f(); }
```

Inside the module the thrown value is a native `SyntaxError` (`e instanceof SyntaxError` is true in a
sync `try`/`catch`). The promise `run()` returns, read through the standalone value adapter
(`wrapCompiledExports` + harness text bridge), rejects with a JS `Error` whose `name` is `"Error"` and
whose message is empty. On the gc target it rejected with a JS `SyntaxError`.

## Implementation Plan

- Find where the adapter converts a native error object crossing out as a rejection reason and map
  the native error kind (and message) to the matching JS constructor, the same way a sync throw is
  mapped.
- Acceptance: `tests/issue-2929-async-eval-exception.test.ts` passes on standalone; drop its `it.fails`.
