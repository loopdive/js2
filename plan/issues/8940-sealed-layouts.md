---
id: 8940
title: "Sealed layouts: which constructors make objects with fixed, typed fields, proven before lowering"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8839, 8869, 8606]
assignee: "ttraenkler/claude-octane"
---

# Which objects can be structs

## Problem

An experiment (2026-12-23, richards and deltablue compiled at five proof stages) showed that a field whose type is
proven is worth a factor of three, and that nothing less reaches V8. The compiler has no fact that says "every object
of this constructor has these fields, and this field is always a number".

## Implementation Plan

- `src/ir/program/sealed-layouts.ts`: the result, without AST. For each constructor a layout or the reason against it;
  for each member access the constructors that reach it; for each function with known callers its types.
- The analysis of 8869 gives the values. It moves to `src/ir/analysis/object-flow/` first.
- Conservative: what is not known is open. One unproven use of one object leaves its constructor open.
- Nothing consumes the facts yet, they are computed only when asked for, and the modules stay byte-identical.
- **Quality criterion:** the proof reads the finished flow and does not evaluate code a second time; each refusal is one
  row; no module above 400 lines.
- **Check:** a test runs programs with every claim checked at run time, on the benches and on hostile small programs.
