---
id: 9342
title: "Prepared IR path: a write of a built-in's bare name"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9149]
assignee: "ttraenkler/npm-corpus"
---

# `BigInt = f` in a module was refused

fraction.js sets a missing `BigInt` itself: `if (typeof BigInt === "undefined") BigInt = function (n) { ... }`. The names a
script declares and `globalThis.Map = f` already replaced a property of the global object; a bare name nothing declares
did not.

## Result

Issue 9307 landed first and stores a built-in the program writes under its bare name on the global object. Its mechanism
stays, and this issue adds its tests, which compare modules and scripts with Node.

Acceptance: `tests/issue-9342-write-of-builtin-name.test.ts` agrees with Node.
