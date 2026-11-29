---
id: 7672
title: "Prepared IR path: `var Math;` at script level makes `Math.exp(1)` throw where node answers"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7666, 7566]
---

# #7672 — a bare `var Math;` breaks later `Math.*` calls

## Problem
`var Math; var g = function(){ return 1 }; … Math.exp(1)` throws on the Prepared path; node answers `Math.exp(1)` (a `var` declaration without initializer does not change an existing global binding). The same happens for `Math.abs`. Behaviour is identical before and after #7666, so it is main's script-scope rule for a bare `var` of a standard global. Found by the #7666 review (2026-11-28).

## Acceptance
- A `var X;` without initializer for a standard global `X` (`Math`, `Object`, `Array`, `Function`, `String`, `Number`, `Boolean`, `Error`) leaves the global's value in place: member calls answer as node.
- `var Math = …` (with initializer) still counts as a replacement (never the built-in afterwards).
- Programs without such a declaration are byte-identical to main.
