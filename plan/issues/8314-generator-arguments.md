---
id: 8314
title: "Carry indexed arguments from generator entry into its suspended body"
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
related: [7562, 7717, 8124]
assignee: "ttraenkler/codex"
---

# Generator arguments across suspension

The 35 ES2015 generator argument-list files fail on 57b466a86970.
A standalone Prepared IR experiment passes 28 on Test262 b363f29d3c43
(2026-12-21). Seven spread calls fail before entry.

## Implementation Plan

Transfer the entry count, incoming parameters and extra positions into the
lifted body. Rebuild the indexed frame using only body value IDs. Restrict
new method support to sync generators. Preserve refusal for object escape,
computed keys and mutation. Exercise interleaved generators, resumed reads,
missing positions and the original Test262 selection.

## Quality criteria

Reuse the existing argumentsUsePlan in analysis/ast-scope and the entry
protocol in functions/arguments-object. Keep method eligibility shared
with classes/prepared-class-refusals and the transfer in async/generator-closures.
No duplicate index analysis or new runtime helpers. Keep computed-key
refusal covered after migrating the previous literal-key refusal probes.
Require no lost passes among the ES5 and ES2015 controls.

## Validation

2026-12-21, main 0e4c7c7c2a6a, Test262 b363f29d3c43. Standalone IR moves
from 0/35 to 28/35 in the ES2015 generator argument-list selection. Seven
spread calls remain compile errors. All 23 ES5 and 140 ES2015 controls
pass with verified IR execution. All 32 generator tests pass, including
interleaved invocations, sparse extra positions, strict and mapped formals.
