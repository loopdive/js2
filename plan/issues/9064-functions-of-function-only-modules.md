---
id: 9064
title: "Tests pin refusals that a module without top-level code no longer meets"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: XS
feasibility: easy
reasoning_effort: low
task_type: test
area: ir
language_feature: modules
es_edition: ES2015
goal: correctness
related: [8093, 8162, 8855, 8879]
---

# Tests pin refusals that a module without top-level code no longer meets

Since #8855 a module without top-level code makes its function values and its namespace object. Four test rows still
expect the refusal "the namespace object of a module that runs no top-level code" and are red on main: three in
`tests/issue-8093-prepared-import-binding-in-function-body.test.ts`, one in `tests/issue-8162.test.ts`. A fifth, in
`tests/issue-8879-prepared-namespace-member-calls.test.ts`, is checked with them.

## Implementation Plan

- Each row compares its program with Node instead of expecting a refusal.
- `ns.x`, where two `export *` provide `x`, runs Node in a process of its own (`issue-8162`): vitest's module loader
  answers the first star's binding, Node itself `undefined`.

## Result

The three files pass. No source changes.
