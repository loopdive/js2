---
id: 9245
title: "test262 runner: a file without the module flag is a Script, also under language/module-code"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: test262-runner
es_edition: ES2022
goal: test262-conformance
sprint: current
files:
  - scripts/test262-module-goal.mjs
related: [3489, 3504, 6491, 9209]
---

# #9245 — The metadata names the goal of a test262 file

## Problem

`scripts/test262-module-goal.mjs` compiles every file under `language/module-code`, `language/import` and
`language/export` as a module, whatever its metadata says. Two ES2022 files there are Scripts and fail for any compiler:

- `top-level-await/new-await-script-code.js` names a class `await`, which only a Script may do.
- `top-level-await/dynamic-import-of-waiting-module.js` has `flags: [async]`. As a module its `$DONE` is no property of
  the global object, so `asyncTest` throws "asyncTest called without async flag".

## Implementation Plan

The path decides only where no parsed metadata is given (callers that pass a category alone). The rule sits in
`hasAuthoritativeModulePath`, which `isModuleGoal` and `isScriptGoal` share. test262 marks each module test with
`flags: [module]`.

Nine files of the pinned test262 lie on those paths without the flag: the two above, `source-phase-import/import-source.js`
and six under `import-defer/syntax` (proposals, not run by default).

Acceptance: `tests/issue-6491-r3-script-goal-and-module-rules.test.ts` covers files with no flags, other flags and
`module`.

## Result

Run 2026-12-25 with CI's runner on the IR path: both files pass on the branch of #9209, which the second one also needs
because its imported module awaits.
