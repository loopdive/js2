---
id: 8074
title: "Standalone: an async export's result does not cross the boundary as a Promise"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: runtime, tests
language_feature: async-functions
goal: architecture
sprint: current
parent: 8057
---

# #8074 — Standalone: async export results are not readable from the embedder

Found by [#8066](./8066-standalone-tests-half-b.md) while retargeting root tests
to `--target standalone` (slice 2 of #8057).

## Problem

Under `target: "standalone"`, calling an exported `async` function from the
test harness does not hand back a settled value: `__promise_boundary_state`
answers `-1`, so `standalone-helpers.ts` has no way to read the result. The
JS-host lane returned a real `Promise`.

## Tests kept as `it.fails` (marker `standalone gap #8074`)

| File | Cases |
|---|---|
| tests/issue-4618-async-nested-fn-decl.test.ts | 1 |
| tests/issue-4618-closure-sibling-class-capture.test.ts | 1 |
| tests/issue-4618-tdz-flag-cells-across-suspend.test.ts | 1 |

## Implementation Plan

- Decide the standalone boundary contract for a returned promise (drain the
  job queue at the boundary and expose the settled state and value through the
  existing `__promise_boundary_*` exports).
- Teach `tests/equivalence/standalone-helpers.ts` (`wrapCompiledExports` path)
  to read a settled promise and return it as a JS `Promise`.
- Acceptance: the three cases above pass as plain `it` on standalone; no new
  host import.
