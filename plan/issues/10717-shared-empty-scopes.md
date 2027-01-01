---
id: 10717
title: "A set of names for every node that opens no scope"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: low
task_type: performance
area: compiler
goal: npm-library-support
related: [10700, 10704, 10711]
---

# One empty set for the nodes that open no scope

## Problem

`scopeNames` (`src/ir/analysis/ast-scope.ts`) remembers the names that a node binds. Whoever looks a name up asks every
node above it, and nearly all of those open no scope: each got an empty `Set` of its own, which stays as long as the
syntax tree. Sampled live heap of webpack's compile on 2026-12-31, minute 25: about 330 of 7,670 MB are sets made in
`collectScopeNames`.

## Implementation Plan

- `scopeNames` remembers one shared empty set where `collectScopeNames` finds no name. Its callers get a `ReadonlySet`.

## Acceptance criteria

- A lookup through 300 nested expressions leaves fewer than ten new sets.
- The 805 programs of the byte comparison keep their bytes.
- Quality: the change stays in `scopeNames`; no caller knows of it.

## Result

`tests/issue-10717-shared-empty-scopes.test.ts` counts the live sets with `v8.queryObjects`. The 805 programs keep their
bytes.
