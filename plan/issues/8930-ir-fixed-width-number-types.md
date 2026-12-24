---
id: 8930
title: "IR: optional number types (`type i32 = number`), plus i64 and u64 on bigint"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: type-annotations
es_edition: multi
goal: performance
related: [323, 3673, 6798, 8886, 8891]
assignee: "ttraenkler/claude-number-types"
origin: "Project lead, 2026-12-24: port the optional number types to the IR, then add i64 and u64"
---

# #8930 — `type i32 = number` on the IR path

## Problem

A program can name a number's width in ordinary TypeScript: `type i32 = number;` and `let a: i32`. Only the ordinary
pipeline reads that (`src/codegen/native-type-annotations.ts`), and it is being removed. The Prepared path ignored the
names on variables and fields and refused them on parameters (measured 2026-12-24 on 7fadac3a4, both backends). The
ordinary pipeline is no model either: `u8` held 256, `u32` answered -1, module variables were not converted and `f32`
emitted an invalid module.

## Meaning

The names are `i8 u8 i16 u16 i32 u32 f32 f64` as aliases of `number`, and `i64 u64` as aliases of `bigint`. Only an alias
the program declares counts, also one imported from another module.

- **A store converts.** A variable, parameter, result or class field of such a type holds what `| 0`, `& 255`,
  `Math.fround`, `BigInt.asIntN(64, …)` and so on make of the stored value. The program means the same as with the
  conversions written out, so it can be tested in Node that way.
- **Arithmetic stays JavaScript's.** `a * b` of two `i32` is a double until it is stored.
- A type inside another type (`i32[]`, `Promise<i32>`) and a cast (`x as i32`) convert nothing.

- A store that names no field, through a computed key (`p[k] = v`) or a value of type `any`, converts nothing.

Refused with the place and the reason, instead of silently left out: optional fields, optional and rest parameters and
parameter properties, a default that reads a typed parameter, a destructuring assignment or a loop head that stores into
such a variable, a compound store or a step whose object or key may have an effect (a call, an assignment, an accessor),
the old value of `x++` on an `f32`, and a program's own `Math` or `BigInt` where a conversion calls it.

An argument is converted where the function is called. A function that a host or another module can call converts its
parameters when it starts as well; a private one does not, because a write to a parameter costs a hot function its fast
form: `rotr(x: u32, n: u32)` with it made a SHA-256 program nine times slower than with `number` (6.9 against 0.8 ms).

Carrying a value differently is not part of this issue: a parameter still travels as a double, an `f32` is rounded after
each operation and an `i64` is a bigint.

## Implementation Plan

Structure: the conversions go into the parsed source before the program is bound, so the IR, the selector and both
backends see ordinary JavaScript and need no change.

- `src/checker/fixed-width-types.ts`: the table of types (conversion, base, literals held as they are) and the planner,
  which asks the checked source which place has which type and decides the edits.
- `src/checker/source-edits.ts`: applies the edits to a second parse of the same text, so positions and the text of
  a function stay. It knows nothing of number types. It reuses the parser and list helpers of `js-variable-split.ts` (#8525).
- `analyzeMultiSource` runs it when the Prepared entry asks for it. A program without such an alias keeps its first
  `ts.Program`, so its output cannot change.
- `src/checker/evaluation-order.ts`: the order of a graph's files, moved out of `analyzeMultiSource`.

Acceptance:

1. `tests/issue-8930-fixed-width-number-types.test.ts` answers the expected values on both backends.
2. No number type is named outside the table; no change in `src/ir/` or a backend.
3. A program without the aliases compiles to the same bytes.

## Result

All ten types work on variables, module variables, parameters, results, class fields, closures, methods and accessors,
on both backends. `src/codegen/native-type-annotations.ts` is not needed by the IR path.

## Review

A review with fresh context ran about 110 programs and found ten faults, all fixed with a test: an array element was
converted to the type of its index, an alias that shares its name with a function was ignored, a default read an
unconverted parameter, an accessor on the way to a field ran twice, and a JavaScript file with an edit lost the
treatment of `require` (#8573), among others.
