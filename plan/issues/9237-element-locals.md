---
id: 9237
title: "A local that holds an array element keeps its number type"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: checker
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 7077, 9238]
import-cycles-allow:
  - checker->ir: 4 # 2026-12-25 (#9237): element-locals.ts asks the pure syntax helpers of src/ir/analysis (ast-scope, carrier-expression, operand-admissibility) instead of a second scope analysis; none of them imports a checker value, so no file cycle arises.
---

# #9237 — A local that holds an array element keeps its number type

`const t = a[i]; a[i] = t + 1;` made the whole array a hash table, where `a[i] = a[i] + 1` keeps it a vector of unboxed
numbers. The type is lost in the same way for `for (let i = a.length - 1; …) a[i] = …`.

TypeScript finds the element type of `const a = []` in what the function stores into it. So it needs the type of `t` to
find that of `a[i]`, and the other way round. It gives up and answers `any` for both.

## Implementation Plan

Patching the oracle's answers was tried first and is not enough: too many places ask the checker itself. So the type is
declared at its source, as `js-variable-split.ts` does for retyped variables (#7077).

- `src/checker/element-locals.ts` (new): before the program is checked, finds the locals that start with something read
  out of such an array and whose every value is a number by its syntax, and declares them with the `declarePrimitives`
  that exists. JavaScript files only: there the native lane holds no program to a declared type.
- `src/ir/dynamic/source-dynamic-contracts.ts`: the initializer of a local lands in the carrier as that of a parameter
  does (#9119), for a program whose array stays the realm's after all.
- Quality: names, stores and operators are asked for with the helpers of `ir/analysis` and `shared/binding-writes.ts`;
  no second scope analysis.
- Correct if every test program answers what the JS engine does, whether its array is a vector or not.

## Results

Best times in ms in V8 (Node 22), 400 rounds over 5,000 elements, 2026-12-25, together with #9238:

| | Main, WasmGC | WasmGC | Main, linear | Linear | V8 with the JavaScript source |
| --- | --- | --- | --- | --- | --- |
| `const t = a[i]; a[i] = t + 1` | 41.2 | 1.2 | 47.2 | 1.4 | 1.9 |

The pinned Acorn compiles to a module of the same size in the same time and still answers 23 of 23 programs.

## Review

A fresh reader found one wrong claim: `const b = a.reverse(); b.push("s")` stored through a second name. `reverse` and
`fill` count now only where their answer is thrown away.
