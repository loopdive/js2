---
id: 9099
title: "Values of sealed instances stay in their own types: int32, null and undefined, globals, arrays"
status: in-progress
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045, 9065]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only; the logic is in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/dynamic/source-dynamic-contracts.ts
  - src/ir/dynamic/source-dynamic-provenance.ts
func-budget-allow:
  - src/ir/dynamic/source-dynamic-provenance.ts::provenanceWith
  - src/ir/dynamic/source-dynamic-contracts.ts::prepareProgramDynamicContracts
---

# Values of sealed instances in their own types

## Problem

After [9045](9045-direct-calls-on-sealed-instances.md) richards takes 300 µs per run (V8: 60 to 80). What its hot
functions still do, read in their Wasm (8b68f77943, 2026-12-24):

- A reference that can be null and undefined becomes a dynamic value at each read, with two tests and a call, although
  only the path that throws uses it.
- The generic read of a null receiver is one arm of a value `if`, so the result of `a.b.c` is dynamic again.
- Integer fields and constants are f64. `state & STATE_HELD` converts them bit by bit.
- `var STATE_SUSPENDED = 2` is a dynamic global: only the checker's order of reads proves a typed one.
- A `var` without an initializer is dynamic.
- `this.blocks[id]` goes through `__member_get`.

## Implementation Plan

- `IrFunctionBuilder.deferValue`: a value that is emitted at each use. `sealed-values.ts` gives the dynamic form of a
  reference this way.
- `sealed-instances.ts`: a receiver known as a reference is tested for null in a statement of its own, whose arm throws.
  What follows has one receiver and the type of its slot.
- `sealed-shapes.ts`: the storage `int32`. The site's value stays a number (f64), and `passes/narrow-integers.ts` takes
  the word where the user is an integer operation.
- `sealed-facts.ts` `holdsScalar`: the analysis knows whether a read runs before the first store of a top-level `var`.
  `module-binding-script-var-home.ts` takes it as a second proof.
- `sealed-locals.ts`: the slot of a `var` without an initializer.
- **Quality criterion:** no new module above 400 lines, and outside `sealed-*.ts` no code knows a sealed type. A program
  without a sealed constructor keeps its bytes.
