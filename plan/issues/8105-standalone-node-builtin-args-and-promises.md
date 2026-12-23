---
id: 8105
title: "Standalone: node: builtin calls get native string structs and their rejections escape unhandled"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: runtime
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8103, 7504, 2701, 2699, 1795]
---

# #8105 — Standalone `node:` builtin arguments and promises

Found by #8103. #7504 converts native string arguments of `node:` builtins
with `_nativePrimitiveToHost`, but on the standalone target the module does
not export what that converter needs, so `fs.stat("/etc/hostname")` still
receives `[Object: null prototype] {}` and rejects with `ERR_INVALID_ARG_TYPE`.
The module also does not observe the rejected host promise, so the rejection
escapes as an unhandled rejection (two run errors in the issue-tests gate
before #8103 contained them in the test).

## Implementation Plan

To be written by whoever picks it up. Acceptance: the two `it.fails` cases
in `tests/issue-2701.test.ts` pass, and the test no longer needs its no-op
rejection observer.
