---
id: 9115
title: "Arrays that hold only numbers become Wasm arrays of f64, also in fields, parameters and captured variables"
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
related: [8944, 8948, 9045, 9065, 9099]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only; the logic is in `src/ir/classes/number-array-sites.ts` and the `sealed-*.ts` modules.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/functions/function-object-lowering.ts
  - src/ir/prepared-program/program-consumer.ts
func-budget-allow:
  - src/ir/prepared-program/program-consumer.ts::materializePhysicalProgram
---

# Arrays of proven numbers

## Problem

navier-stokes takes 104 ms per run and crypto 79 ms (V8: 3.1 and 2.3). Both spend their time in arrays of numbers whose
elements are dynamic values: each read looks the element up by a dynamic key and gives a box, each write makes one. The
same programs with these arrays as Wasm arrays of f64, written by hand, take 3 to 6 ms.

## Implementation Plan

1. **Facts**, `src/ir/analysis/object-flow/number-arrays.ts`: the arrays that a literal or `Array` makes, that hold
   numbers, holes and nothing else, and that the file only indexes with numbers, asks for their `length` and hands on.
   Each other use (a method, a conversion, `in`, an iteration, a pattern, `arguments`, a built-in function) refuses the
   array, and so does an access that another kind of value reaches. A name that nothing declares throws where it is
   read and gives no value (`names.ts`): crypto stores one in a digit.
2. **Representation**: one more shape under the header of the sealed instances (`classes/sealed-shapes.ts`), so that
   fields, parameters, results and locals carry the array through the storage they have for an instance. Its slots are
   the existing vector of f64 and an ordinary object for the keys that are no dense index.
   - A hole is `HOLE_F64_BITS`, which the f64 vectors use already. No arithmetic gives a signalling NaN.
   - A read in bounds is one `array.get`. Outside it is a hole, or a key of the other object.
   - A write at the end grows the vector by doubling (`js.vector.elem-set.f64`).
3. **Values that are a number or undefined** (an element, a `var` before its first store) as one f64.
4. **Captured variables** and direct calls of functions that a constructor makes for its instance (navier-stokes).

- **Quality criterion:** no second array representation, no new module above 400 lines, hooks only in `from-ast.ts`.
  A program without such arrays keeps its bytes.

## Facts (2026-12-24, on c67e4264d7)

`tests/issue-9115-number-arrays.test.ts` runs each program and compares every value with what the facts say.

| Program | places that make such an array | accesses that reach nothing else |
| --- | --- | --- |
| navier-stokes | 7 of 12: all of the solver | 94 of 116 |
| crypto | 8 of 17: all digits | 171 of 222 |

The other places hold strings, instances or suites, or write `length` (crypto's random pool). 16 to 33 ms per program.
