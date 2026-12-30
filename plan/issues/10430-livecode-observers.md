---
id: 10430
title: "Exercise indirect calls and weak roots with the current LiveCode interface"
status: in-review
sprint: current
created: 2026-12-29
updated: 2026-12-29
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: test
area: testing
goal: ci-hardening
parent: 10339
related: [9543, 10059, 10427]
assignee: "ttraenkler/codex"
---

# Exercise indirect calls and weak roots with the current LiveCode interface

## Problem

The reachability test fails on main before any of its assertions run. `LiveCode` now
expects a `NamedByCode` observer. The indirect-call and weak-root fixtures still pass
only a packed module. Walking an instruction then reads `instruction` on undefined.

## Implementation Plan

Supply the required observer in both fixtures. Confirm the indirect-call test still
checks both compatible and incompatible signatures. Retain the weak-root checks
for writes behind control flow. Run both complete test files and keep production
code unchanged.

## Verification

Both files passed all four tests, including signature equivalence for indirect
calls, writes through control flow, collection updates and the playground import
list. Both fixtures type-check individually with the repository as the TypeScript
root. The indirect-call fixture now starts from the standard empty module and uses
typed instructions instead of casting an incomplete object through unknown.
The production module and the expected reachability set are unchanged.
