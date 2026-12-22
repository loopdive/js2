---
id: 8306
title: "Keep the generator constructor chain reachable through prototypes"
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
related: [8038, 8130, 8138]
assignee: "ttraenkler/codex"
---

# Make the generator constructor chain reachable through prototypes

A generator function exposes its constructor through its prototype even
when the script never names the global Function binding. The realm already
knows the constructor, but it required both generator and function families.
A generator now requests its constructor's parent during source planning
and during dependency collection for the actual Prepared generator.

## Verification

Against 9b847c5af672 on 2026-12-21 with Test262 b363f29d3c43, compare
137 files in the GeneratorFunction, GeneratorPrototype and ES5 Function
groups, including prior generator prototype misses. ES5 stays at 40/48.
ES2015 rises from 64 to 66/89. Both extensibility tests pass on verified
standalone IR, with no lost passes. Dynamic code construction from strings
remains separate work.

Replace the old expected aborts for constructor access, an own key query
and enumeration with Node comparisons. Also check the parent identity,
extensibility and the inherited constructor visible after deletion.
