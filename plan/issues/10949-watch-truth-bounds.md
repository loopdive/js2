---
id: 10949
title: Track comparison limits only when recognizing an absolute value test
status: in-review
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
feasibility: easy
task_type: performance
goal: performance
area: ir
related: [9375, 9639]
---

## Problem

Numeric truth recognition examines both x > n and n < x. Merely reading
the literal in the watch optimizer records a dependency on its value.
The matcher examined n even if x was not an absolute value. A change to
an otherwise movable limit then invalidated the optimized program.

## Implementation Plan

Reject a non-magnitude operand before requesting the other definition.
Retain the f64 zero check in either operand order for genuine absolute
value tests, including negative zero. Inline the single-use magnitude predicate.
This does not change validation or the rules for reusing a revision.

## Verification

On 7455e1737031 three revision and two watch assertions failed.
With the early return all 40 tests in the watch, revision and command
optimization suites passed, including edits that still require a new
optimization and the explicit test for observing abs limits.
