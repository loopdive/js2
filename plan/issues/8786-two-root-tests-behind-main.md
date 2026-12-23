---
id: 8786
title: "Two root tests still expect a stop that main no longer has"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: xs
feasibility: easy
task_type: test
area: tests
language_feature: arguments-object
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7471, 7562]
---

# Two root tests still expect a stop that main no longer has

## Problem

Red on main 7f8d7653, 2026-12-23, because the programs got better (found by another session on 0e2c8699):

| Test | Expected | Now |
|---|---|---|
| `issue-7562-prepared-arguments`: a nested function declaration in a function with a parameter `arguments`, called as a method | run-time abort | answers as Node does |
| `issue-7471-prepared-delete`: `delete f.arguments` | refused by name when compiled | compiles, and stops with the same reason at run time (since PR 8499) |

## Implementation Plan

Tests only: the first row moves to the list compared with Node, the second to the list of run-time aborts, with its
reason. Nothing is skipped or loosened.

## Result

2 of 107 red before, 107 of 107 pass after, on main 7f8d7653. Which PR changed the first row was not looked up.
