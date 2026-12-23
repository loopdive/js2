---
id: 8218
title: "Preserve ReferenceError in discarded direct eval compound assignments"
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
related: [7363, 7372, 8004]
assignee: "ttraenkler/codex"
---

# Compound assignment in a direct eval with an unresolvable target

A direct eval inside an ordinary callback can see local bindings. Running
the text as a separate script is only correct if its reference resolution
is proved equivalent. In the ES5 compound assignment failures the left
operand has no binding and GetValue throws before a write.

## Implementation Plan

- Discover a discarded, literal, standalone direct eval containing a single
  identifier compound assignment with a numeric literal. Preserve any
  inherited strict directive. Reject intervening bindings and arguments.
- At admission require the joined program to prove the name absent and
  the global eval binding pristine. Reject unknown writes through aliases
  or unseen code. Use the existing unresolvable read in the called script.
- Leave eval with local variable creation on the existing path. Its right
  operand can change the environment after the reference was resolved.

## Validation

Compare strict and sloppy callers against Node. Check local and catch
bindings, with, extra statements, global stores, and replacement of eval.
Replay ES5 compound assignment failures and adjacent controls with the
original harness on the same standalone IR parent and candidate.
