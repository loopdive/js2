---
id: 8625
title: "Prepared IR path: `Temporal`, which no realm holds yet, is unbound"
status: done
assignee: ttraenkler/session-m
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: global-environment
goal: ir-full-coverage
sprint: current
related: [7586, 7978, 8004, 8045, 8403]
---

# #8625 — `Temporal` is unbound

## Problem

`typeof Temporal` refuses on the standalone Prepared path: "identifier "Temporal" is not in scope". The enumeration of
the global object knows that the realm has no such property (`STANDALONE_ABSENT_GLOBAL_NAMES`, #8045); the question
"may the realm's global environment hold this name?" (`isUnheldGlobalName`, #8004) does not, so the name counts as one
the realm might hold and that the path cannot read.

Nine ES2026 files of `Array/fromAsync` include `temporalHelpers.js`, whose functions name `Temporal`. It is the last
of several refusals they meet, so **this change alone passes no test262 file on main**:

- Main (`94e3b03b71`, 2026-12-22) refuses all nine before it reaches `Temporal`: eight at a class inside a function
  (#7842), one at an async function.
- On a local tree of main plus the open ES2026 pull requests, `Temporal` is their reason. With this change
  `asyncitems-operations` passes there, but compiles in 98 s, over the runner's limit;
  `mapfn-result-awaited-once-per-iteration` compiles as slowly and then traps. The other seven were not run to the end.

## Implementation Plan

`Temporal` moves out of the list of names only a host defines, where it was the exception, and `isUnheldGlobalName`
(`src/ir/program/builtin-prototype-keys.ts`) answers for it, as for the TypedArray constructors of a later edition.
The enumeration asks that predicate already. A realm that gets `Temporal` drops the one constant.

**Not here:**

- The host names of the list (`$262`, `print`, `window`, …) keep refusing. #7586 decided and tests that a runner's name
  is not proven absent.
- `"Temporal" in globalThis` and `globalThis.Temporal` still abort at run time, and a sloppy write (`Temporal = 5`)
  still refuses, as on main; so do `new Temporal(…)`, `delete Temporal`, `Temporal ||= v` and `Temporal?.x`, as for
  any unbound name.

### Acceptance criteria

1. The programs in `tests/issue-8625-prepared-temporal-unbound.test.ts` answer as node does.
2. One predicate decides it for a read and for the enumeration; `$262` still refuses by name.
