---
id: 7751
title: "Forward fixed arguments when a selected method is Function.prototype.call"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: []
related: [3673, 7557]
---

## Implementation Plan

On a named `.call` site with an explicit receiver argument, test the identity of the already selected function. When it is the realm's `Function.prototype.call`, pass the original target, receiver and remaining arguments to the existing fixed-arity method dispatcher. Keep the ordinary dispatcher for replacements. This preserves lookup and argument evaluation order and the actual argument count.

## Verification

The December 3 Session B build of Acorn 8.16.0 exercised the new path 53,317 times per self-parse, including 32,468 calls in `finishNode`. It returned the same syntax trees as JavaScript for all 23 inputs and required zero imports. On Apple M4 with Node 25.9.0, forward and reverse warm medians changed from 233.93 to 222.33 ms and 232.01 to 221.53 ms. The candidate won 58 of 62 pairs. The old direct ES2025 build took 69.74–71.74 ms and native JS took 3.99–4.08 ms. The Session B integration includes other compiler work required for the full parser.

The matched official 52-file method-call cohort had the same 44 passes before and after the optimization. Eight separate controls covered built-in replacement, getters, exceptions, bound targets, primitive receivers and surplus arguments. The PR regression calls the same site twice, replacing its method during the first argument-list evaluation.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7780 (`3e6b7ea484`, 2026-12-04).
