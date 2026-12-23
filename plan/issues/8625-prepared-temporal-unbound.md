---
id: 8625
title: "Prepared IR path: `Temporal`, which no realm holds yet, is unbound"
status: done
assignee: ttraenkler/session-m
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: test
area: ir
language_feature: global-environment
goal: ir-full-coverage
sprint: current
related: [7586, 7978, 8004, 8045, 8403]
---

# #8625 — `Temporal` is unbound

**Solved on main.** `isUnheldGlobalName` (`src/ir/program/builtin-prototype-keys.ts`) asks
`STANDALONE_ABSENT_GLOBAL_NAMES`, which holds `Temporal`, for a read as for the enumeration of the global object. This
issue pins it with a test: all six programs answer as node does with main's sources (2026-12-23, main `692079df2a`).

## Problem

On main `94e3b03b71` `typeof Temporal` refused on the standalone Prepared path: "identifier "Temporal" is not in
scope". The enumeration of the global object knew that the realm has no such property; the question "may the realm's
global environment hold this name?" did not.

Nine ES2026 files of `Array/fromAsync` include `temporalHelpers.js`, whose functions name `Temporal`. It is the last
of several refusals they meet, so the rule alone passes no test262 file.

## Implementation Plan

No source change. `tests/issue-8625-prepared-temporal-unbound.test.ts` holds the programs. A realm that gets
`Temporal` (#8373) takes the name off the list and removes the test with it.

### Acceptance criteria

1. The programs of the test file answer as node does.
2. No second place decides that `Temporal` is absent.
