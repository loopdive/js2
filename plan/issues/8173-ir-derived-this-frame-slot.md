---
id: 8173
title: "Prepared IR path: a typed frame slot for a derived constructor's `this` binding instead of its dictionary record"
status: backlog
assignee: ttraenkler/claude-es2015-w14
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: Backlog
parent: 7838
depends_on: [8167]
related: [7844]
---

# #8173 — a derived constructor's `this` in a typed frame slot

## Problem

[#8167](8167-ir-class-extends.md) binds a derived constructor's `this` (BindThisValue, §9.1.1.3.1) in a record: a
null-prototype realm object that the trampoline makes and passes as a leading parameter, keyed `"this"`
(`src/ir/derived-constructors.ts`). Every `this` read is a `js.object.get` and a tag test, every `super(…)` a
`js.object.define-data`. The record stands in for a mutable cell because a unit's parameters must be carriers: the
direct-call ABI refuses a ref cell.

The record costs an allocation per construction and a hashed lookup per `this` read, and it is what keeps a closure
over a derived constructor's `this` (an arrow that reads `this` or calls `super(…)`) refused: the record is no
capture.

## Direction

Give the unit a typed frame slot for the binding: a ref cell that the ABI admits as a leading parameter (or a frame
local that the trampoline and the unit share), unbound as a sentinel, so `this` reads are a `struct.get` and a null
test. The same slot can then be captured, which lifts the refusal of arrows over a derived `this` and `super(…)`.

## Implementation Plan

To be written before code, after a yield run on current main (arrow-over-`this` refusals in the class subset of
#8167), with the module (`derived-constructors.ts`, the closure ABI in `src/ir/core/closure-invocation-callables.ts`)
and the duplicate it removes (the record helpers `boundThis`, `thisKey`).
