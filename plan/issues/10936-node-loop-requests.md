---
id: 10936
title: "Link bounded Node loop requests through the relocated loader and test runner"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10830, 10843, 10895, 10932]
---

# Node loop requests in the shared loader and test runner

## Implementation Plan

- Integrate both existing loader branches. Preserve the relocated file
  layout, package errors and dynamic import work alongside the command
  compiler's bounded loop analysis. Use a single request evaluator.
- Reproduce Node's unchanged test-require-module-twice.js. Verify each
  computed module and its repeated require against native v24.24.0.
  Investigate any remaining errors after resolving the loop inputs.
- Exercise bounded and unknown inputs, lazy branches, CommonJS and ES
  cache identity. Check the original tests of both branches.

## Result

Integrated the bounded loader and static link analysis into the relocated
Node sources. The runner now sees all six names in the original loop.
After linking, the program finished successfully but two checks still
flagged it. In an ES module a declared lexical exports binding is local.
A strict comparison of a constructor never passes that reference on or
calls it. Retain the checks for globals, unknown require bindings,
constructor calls, aliases and other operations.

The unchanged Node test es-module/test-require-module-twice.js passes
under native Node v24.24.0 and in prepared standalone Wasm with no
missing modules or unverified operations. Nine other selected ES module
tests had unchanged program inputs and diagnostics versus the runner
parent. All 32 unrelated controls retained their linked source and
diagnostics. The five new regressions in
[the require and ES module suite](../../tests/issue-10915-node-require-esm.test.ts)
share its test library to avoid compiling it twice.

The unchanged implicit extension case passes. The two dynamic import
ordering cases still fail at compile time on the data URL re-export in
data-import.mjs. These observations are local, not a full survey.
