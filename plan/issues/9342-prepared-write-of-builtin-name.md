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
task_type: test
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

## Implementation Plan

#9307 landed the same change first (`namesGlobalProperty`, `globalPropertyStorage`). What stays here are the programs of
`tests/issue-9342-write-of-builtin-name.test.ts`, which cover more forms of the write than its own test: patterns,
`for (Map of …)`, `||=`, `++`, a strict write of a name that does not exist, and scripts.

Acceptance: those programs agree with Node.
Code quality: no second mechanism beside #9307's.
