---
id: 8240
title: "Keep strict eval vars private while updating Script bindings"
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
related: [7363, 8238]
assignee: "ttraenkler/codex"
---

## Strict direct eval at Script scope

When direct eval inherits strictness or supplies its own directive, declarations
belong to a new variable environment. The caller still observes assignments to
outer bindings. A publishing Script would leak the private vars. Lower the
original text into a strict activation invoked afresh at the paired site.

Only discarded direct calls at Script scope qualify. All identifiers must be
simple vars in the entry or the eval, excluding arguments and eval. Accept
literals and binary expressions over those bindings. Preserve early error
checks, source identity, the realm checks and the existing refusal for scopes
that may shadow an outer binding. The called body retains line breaks.

## Verification

Run the strict rerun failures from the ES5 and ES2015 inventories on standalone
IR. On 375e81ce7da04 the 11 files move from zero to eight passes. All eight
line terminator files now pass both modes. Three indirect eval block function
files remain outside the direct call proof. Check private hoisting, repeated
activation, caller writes and excluded forms against the Prepared entry.
