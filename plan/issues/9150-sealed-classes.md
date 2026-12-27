---
id: 9150
title: "Instances of classes are structs with typed fields, and their methods direct calls"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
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
  of 9117). No private name, and no `super` but a leading `super(…)` whose arguments do not read `this`.
- `classes/sealed-constructors.ts`: a class qualifies whose `new` only makes the object and runs the constructor. It has
  no [[Call]] to fall back on, so its constructor needs a body for direct calls, and so does each `new` of it.
- `from-ast.ts`: `liftBodiesApart` serves the function expressions of 9117 and the units of class code.
- Classes with `extends`: `super(…)` is a direct call of the parent's body.

Programs of several modules, which have no structs at all today, are a step of their own.

**Quality criterion:** no arm that asks "function or class" outside `sealed-callables.ts` and `sealed-constructors.ts`.

## Result (2026-12-24)

One source file each, best of 9 runs in one process on a shared box, base 02be8a29e2:

| Program | V8 | before | now |
| --- | --- | --- | --- |
| scheduler with seven classes, four of them derived | 20.1 | 589 | 56 ms |
| binary trees | 4.0 | 60 | 4.1 ms |
| six shapes with one method | 2.3 | 12.4 | 3.0 ms |
| five bodies of seven Numbers in an array | 1.2 | 79 | 15.6 ms |

The bodies spend what is left on the dynamic reads of the array's elements. 110 random programs of classes agree with
the engine, but for two whose text conversion of an ordinary object traps on the base too.
`tests/helpers/sealed-claims.ts` compares the claims about classes with a run as well.

## Review

A review with fresh context (75 written programs, 28 random ones) found one wrong answer, `this` inside the arguments of
`super(…)`, fixed with a test, and points on structure: two copies of "gives no value", two of "can take a direct call",
and a class question outside the two modules. All are applied.

## After the merge with main (2026-12-25)

The Octane modules (richards, deltablue, raytrace) are identical to the byte with and without this change: they have no
`class`. `tests/issue-9025-class-instance-records.test.ts` checks the general path for classes, which its program no
longer took; it now spells `caller`, of which the analysis says nothing. `tests/issue-8839-type-view.test.ts` expected
the types from before 9099.

## Heirs of a function or a built-in class (2026-12-25)

A class two steps below a function, a built-in class or a class without a constructor was refused ("super used with no class 'this'
binding"): the class between had a body for direct calls, in which its own `super(…)` could be no direct call. `sealed-callables.ts` now
gives a constructor with `super(…)` a body only where its parent has one.
