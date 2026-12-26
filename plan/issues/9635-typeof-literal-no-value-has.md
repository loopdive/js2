---
id: 9635
title: "react-dom/client compiles again: typeof of a proxy compared with \"unknown\""
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: npm-library-support
related: [9612]
---

# #9635: react-dom/client compiles again: typeof of a proxy compared with "unknown"

## Problem

On main 848c0a7520 react-dom's client entry stops with "Cannot read properties of undefined (reading 'cond')". React
asks `"unknown" === typeof x`. No value has that type, so the comparison has no kind to test. For a value that can be a
proxy the compiler still built the test, out of no kinds.

## Implementation Plan

- `src/ir/program/dynamic-value-legalization.ts`, case `string.eq`: what a proxy stands for can be of every other
  admitted kind, so those are the kinds the comparison starts from. No kind left or all of them left is a constant
  answer, for a proxy as for every other value.
- Code quality: one rule for all values, the two special cases for proxies go.
- Acceptance: `tests/issue-9635.test.ts`; react-dom's client entry compiles.

## Result

The test fails with the error above on main and passes with the change.
