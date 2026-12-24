---
id: 9150
title: "Instances of classes are structs with typed fields, and their methods direct calls"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045, 9117, 9025, 9145]
assignee: "ttraenkler/claude-unproven-types"
# 2026-12-24: the bodies of class code are lowered where the other sealed bodies are (`liftBodiesApart`), one call and
# the loop moved into a function; the logic is in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
---

# Instances of classes are structs

## Problem

[8948](8948-sealed-layout-structs.md) and its successors turn the instances of constructor *functions* into structs with
typed fields, and calls of their methods into direct calls. The analysis (`sealedLayouts`) types the fields of `class`
instances just as well, but the lowering refuses them, so a program written with `class` stays on dynamic objects.

## Implementation Plan

One mechanism: a class is a function object whose code is its constructor (`codeOf`). Nothing gets a second path.

- `classes/sealed-callables.ts`: constructors and methods of a top-level class are typable. Their unit serves the
  function object with its dynamic contract, so the body for direct calls is always one *apart* (the `sealed-body` role
  of 9117). No `super`, no private name.
- `classes/sealed-constructors.ts`: a class qualifies whose `new` only makes the object and runs the constructor. It has
  no [[Call]] to fall back on, so its constructor needs a body for direct calls, and so does each `new` of it.
- `from-ast.ts`: `liftBodiesApart` serves the function expressions of 9117 and the units of class code.
- Programs of several modules: each module without imports is analysed alone; its exports are handed out.
- Classes with `extends`: `super(…)` is a direct call of the parent's body.

**Quality criterion:** no arm that asks "function or class" outside `sealed-callables.ts` and `sealed-constructors.ts`.
