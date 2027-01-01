---
id: 10939
title: Restore compact record coverage for live builtin reads
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: test
area: ir
goal: npm-library-support
related: [9941, 10588]
---

## Problem

The record-enabled check for Object.getPrototypeOf reaches a different
representation on 7455e1737031. Both memory targets return the right
values but fail the structural assertion at line 86. Allowing another
factory name would hide that the program no longer exercises a compact
record alongside the live own-data probe.

## Implementation Plan

Use the existing ordinary-instance fixture in the record-enabled prelude.
Keep the prototype workload and every identity, getter, exception,
shadowing and miss check. Compare the compact factory's presence directly
with the requested case so the control must also exercise a distinct path.
Keep the compiler and shared helper untouched.

## Validation

On 7455e1737031 both controls passed and both record-enabled cases
failed at the factory assertion. With the corrected prelude all four
cases and six related singleton-read checks passed under IR_VERIFY_ALLOC.
The receiver lookup still has to call the original getter on a miss.
