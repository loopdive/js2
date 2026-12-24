---
id: 8942
title: "The object flow analysis of the type view moves into the compiler"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8839, 8869, 8940]
assignee: "ttraenkler/claude-octane"
---

# One analysis for the tool and the compiler

The analysis of 8869 knows which objects reach which place. The compiler needs the same answer to give objects typed
fields (8940), and a second analysis would be a copy.

## Implementation Plan

- `scripts/lib/type-view/analysis/**` and `operators.mts` move to `src/ir/analysis/object-flow/**`. The type view imports
  them from there.
- What the compiler proves arrives as a function, so that the analysis does not know the type view's observations.
- `node:vm` goes: `src/` also runs in a browser. The global names that a bare V8 context has are listed instead, which
  keeps what a host adds out as before.
- The compiler does not call it yet, so every module keeps its bytes.

## Result

The types of all nodes of five Octane programs and Acorn 8 (38,275 nodes with a type) are the same before and after,
compared by hash on 2026-12-24 against main 685d94bc61. The tests of 8839 and 8869 pass unchanged (39).
