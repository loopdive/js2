---
id: 8933
title: "A typed closure that assigns to its own parameter crashes the compiler"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: closures
goal: ir-full-coverage
sprint: current
related: [8934]
---

# #8933 — a typed closure that assigns to its own parameter crashes the compiler

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). On the Prepared path, on WasmGC and linear memory, the compiler throws instead of compiling or refusing by name:

```ts
export function f(v: number): number {
  const g = (x: number): number => { let s = 0; while (x > 0) { s += x; x--; } return s; };
  return g(v);
}
```

`IrProgramDriverInvariantError: ir/from-ast: increment/decrement of non-slot "x" — mutation pre-pass should have detected it (f__closure_0)`

| Function that writes its parameter `x` | Result |
| --- | --- |
| arrow function, `x++`, `x += 1` or `(x = 2)` in a conditional | throws |
| function expression, `x += 1` | throws |
| nested function declaration, `x += 1` | throws (`f__nested_g_0`) |
| string parameter, `x += "a"` | throws |
| top-level function | right |
| arrow function that copies `x` into a `let` first | right |
| JavaScript without annotations | right |

## Cause

Not traced to the line. A top-level function asks `functionMutations` (`src/ir/functions/function-hoisting.ts`) and gives a
written parameter a slot. The body of a closure or nested function with a primitive parameter binds the parameter as a plain
value, so the write finds no slot.

## Implementation Plan

- Bind the parameters of closures and nested functions through the same step that top-level functions use, instead of adding a
  second test for writes. That step already asks `functionMutations`.
- No new module. One place decides whether a parameter needs a slot.

## Acceptance criteria

1. Every row of the table answers as Node does, on both backends.
2. A closure that captures a parameter which another closure writes also answers as Node does.
3. Programs without a written closure parameter keep their bytes.

## Result (2026-12-24)

`liftClosureBody` found the written parameters of every closure but gave a slot only to those of two callers; it now does so for
all. `liftNestedFunction` asks `functionMutations` as `lowerFunctionAstToIr` does and stores through the same
`lowerMutableParameterStorage`.

A written parameter of type `string` or of an object type no longer crashes the compiler, but is refused by name, as in a top-level function: `mutable
parameter "x" has no slot representation`. A typed text variable that changes has the same gap, so it is not one of closures.

Test: `tests/issue-8933-written-closure-parameter.test.ts`: six programs on both backends against Node, a parameter that a closure
inside shares and a captured one among them, and three whose block declares a variable of the parameter's name: that is no
write of the parameter (`functionMutations`), which also spares a top-level function its slot.
