---
id: 9383
title: "Arrays of class instances become Wasm arrays, also across modules"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9115, 9150, 9151, 9165, 9178]
depends_on: [9178]
assignee: "ttraenkler/claude-unproven-types"
# Hooks only, from the row of 9115 and 9151; the logic is in `src/ir/classes/proven-array-*.ts` and `sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/passes/constant-fold.ts
  - src/ir/functions/function-object-lowering.ts
  - src/ir/prepared-program/program-consumer.ts
func-budget-allow:
  - src/ir/prepared-program/program-consumer.ts::materializePhysicalProgram
---

# Arrays of class instances

## Problem

[9115](9115-proven-number-arrays.md) and [9151](9151-proven-instance-arrays.md) prove which arrays hold only numbers or
instances, for constructor functions in one file. [9150](9150-sealed-classes.md) and [9165](9165-sealed-classes-of-modules.md) give
`class` instances structs, in all modules of a program. Together they still lose the array: a `class` constructor counted
as unknown code, and only one source was searched.

## Implementation Plan

- `proven-arrays.ts` visits every source of the program, and the maps of places are built over all sources, as
  9165 does for its other facts. No second analysis.
- `new C(array)` and `super(array)` pass the array to the constructors of the program, whose parameters the flow already
  follows. This needs a class whose whole chain of superclasses is the program's: a superclass of the engine
  (`class L extends Array`) runs code that is not.
- `steady.ts` searches the statements of all sources for other stores.
- `program-sealed-classes.ts` already makes copies of a struct type for its twins. The census of the types that a
  program defines did not know these copies, so a family with a string field was refused. One function lists the types
  for both.

Quality: the analysis stays the one of 9115 and 9151, no arm for classes beside the one for functions.

## Result

Milliseconds, best of 9, on a machine with other work; WasmGC before this change and after, and linear memory after:

| Program | V8 | before | WasmGC | linear memory |
| --- | --- | --- | --- | --- |
| planets as objects in an array | 1.2 | 12.5 | 3.5 | 4.3 |
| shapes of a class family in an array | 3.6 | 4.1 | 1.2 | 2.5 |
| scheduler with seven classes | 13.6 | 35.5 | 27.1 | 38.8 |
| binary trees (no arrays) | 3.3 | 4.5 | 4.4 | 2.2 |

- `tests/issue-9383-arrays-of-class-instances.test.ts`: a family with a string field, arrays through constructors and
  `super`, refusals, holes and `null`, three modules.
- 60 random programs with classes answer as the engine does.
- Not covered: an instance that a program turns into text (`"" + shape`) keeps the general layout, as before.

## Review

An agent with fresh context found two kinds of programs that went wrong, both fixed with tests:

- A constructor that returns its argument (`class A { constructor(l) { return l; } } class B extends A { x = 5; }`):
  `new B(array)` puts a field on the array, and no expression shows that. New here.
- An array given as an iterator or as an iterator's result: `for…of` reads `next`, `done` and `value` of it. From 9151.

`ProgramFlow.takenApart` now keeps what the language itself reads or changes, and such an array keeps the general form.

Its remarks on structure are applied: `array-uses.ts` holds what a program does with arrays, apart from
`proven-arrays.ts`, which decides; the clock finds the statement of a store directly, where each read searched all
statements of the program; a test asserts that the arrays of three modules are Wasm arrays.
