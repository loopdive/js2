---
id: 8227
title: "Recognize literal Function before effectful script execution"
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
related: [7487, 7980]
assignee: "ttraenkler/codex"
---

## Problem

A possible reflective store later in a script can block a literal Function
call even when the script has only initialized ordinary functions and data.
ES5 Function constructor cases also put their first call in a try block.

## Implementation

Follow the first evaluation into the try body. Recognize var initializers
that cannot call user code and fixed ordinary property writes on hoisted
functions and their fresh prototypes. Reject binding replacement, computed
writes, prototype replacement and calls. Keep the existing eval policy.

## Validation

Compare the 28 previously refused Test262 scripts on the standalone IR
path. Exercise positive cases and counterexamples in the #7980 suite,
including prototype aliasing, setters and computed keys.
