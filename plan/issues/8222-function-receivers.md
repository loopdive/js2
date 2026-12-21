---
id: 8222
title: "Use the live method of a Prepared function expression"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7560]
assignee: "ttraenkler/codex"
---

# Closure receivers in standalone scripts

A function expression already has a function object but its immediate
method call still reached the unsupported class receiver path.

## Implementation Plan

Use the existing member call protocol for closure receivers when the
resolver creates function objects. Pack the closure once, read the live
method before evaluating arguments and retain the original receiver.
Keep the existing optional-call and spread restrictions.

## Validation

Compare strict and sloppy receivers, argument effects and abrupt completion
with Node. The complete call and apply directories on 9d1017c86f9e5 and
test262 b363f29d3c43 went from 57 to 69 of 97, with no lost passes. All 12
gains were verified on standalone IR, ten on the ES5 failure list.
