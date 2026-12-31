---
id: 9115
title: "Arrays that hold only numbers become Wasm arrays of f64, also in fields, parameters and captured variables"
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

## Result (2026-12-24)

CPU ms per run, minimum / median, node 22.24, every build in its own process, builds alternating, 3 rounds of 12. The box
was shared (load 12 to 18), so differences below about 25 % say nothing.

| Program | main 2d6da74dda | parent c67e4264d7 | here | by hand |
| --- | --: | --: | --: | --: |
| navier-stokes | 83.3 / 133.8 | 103.7 / 131.5 | 15.4 / 16.7 (10.7 in a quieter series) | 5.8 to 7.0 with vectors that grow and f64 indices |
| crypto | 99.5 / 106.9 | 76.0 / 95.6 | 20.2 / 24.1 | 5.8 for its three modular powers |

richards, deltablue and raytrace show no difference beyond the noise. The goal of 3 to 6 ms is not reached.

- **Holes: a marker, not a count.** Without the marker's only cost on the fast path, `x + -0` where a value can be a
  hole, navier-stokes takes 10.6 / 15.7 instead of 11.1 / 14.8 and crypto 20.3 / 26.2 instead of 19.6 / 24.2: no
  difference that this box shows. A count could save no more than that and would have to be kept at every write.
- **What brought the time down in navier-stokes:** the arrays alone 135 to 106 ms, typed parameters, cells, sums and boxes made
  only where needed 29.8, typed slots of hoisted `var`s 13.9. In crypto the typed parameters of `am3` took it from 45 to 23.
- **Checks:** every claim is compared with a run of the program (`tests/helpers/number-array-claims.ts`). 229 random programs
  answer as node does, all with such arrays. The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes. Acorn
  gives 23 of 23 equal syntax trees. Behind `wasm-opt -O4` the NaN payload test and two others still hold.

### Left out

- Only programs with a constructor get such arrays: without one there are no sealed facts at all.
- Elements that are int32 or instances; methods (`push`), writes of `length`, iteration and patterns: the array stays an ordinary one.
- An array in a captured variable that a closure writes stays a dynamic reference and is cast at each access.
- What `am3` and `lin_solve` still pay for: the test that an f64 key is an index (removing it gave crypto about 2 ms), ToInt32 of
  sums (about 3 ms) and `null` tests of array parameters. Indices as i32 are the work of #8963 and #8964.

## Independent review (2026-12-24)

A reviewer with fresh context read the diff and ran small programs, 52 programs that change `Array.prototype` or
`Object.prototype` and a second generator of random programs, against node and against `c67e4264d7`. In each program below,
`function V(n) { this.a = new Array(n); } var v = new V(3);` comes first. Tests: `tests/issue-9115-array-surroundings.test.ts`.

1. **Refused at compile time, fixed.** `function* g(v) { v.a[0] = 2; yield 1; }`: a type that names its class by a reference
   still has the placeholder index when the async plan is checked (`async-plan.ts`). #9099 has the same fault for
   references: `function* g(v) { yield v.p.x; }`. A vector is now kept in a frame the way strings and closures are.
2. **A valid program ended, fixed.** `var x; function* g() { x = v.a[1]; x = 3; }`: a generator or async function lost the fact
   that a captured variable is a number or undefined (`generator-closures.ts`).
3. **A valid program ended, fixed.** `v.a[0] = 1; v.a[0].toFixed(1)`: the receiver's box was made in one branch and used in another.
4. **Wrong result, fixed.** `Object.prototype.missing = "x"; v.a[0] = missing; v.a[0]` gave NaN: a name that nothing declares can
   still be a property of the global object. It now has the values that any object or `Object.prototype` holds, which
   also replaces the separate set of stored names.
5. **Valid programs ended, fixed.** `[1, , 3][1] === undefined` in a local array, and `v.a.length === undefined`.
6. **Duplicate, fixed.** The test that an f64 is exactly an index is the one of `array-element-lowering.ts`.
7. **Second representation, rebutted.** The elements are the existing f64 vector with its hole and growth. The struct around it
   is needed: it gives the array its identity and its header, and holds the keys that are no index.

**The two costs named above stay.** Hand-edited modules, CPU µs minimum / median at load 20 to 30:

| Module | as built | without `null` tests of the arrays | without the test that a key is an index |
| --- | --: | --: | --: |
| navier-stokes | 11525 / 14607 | 11418 / 14257 | 7610 / 8804 |
| crypto | 25150 / 27912 | 19965 / 26035 | 21450 / 23055 |

The `null` tests cost nothing measurable in navier-stokes, and in crypto the medians differ by less than the noise. The
index test costs a third of navier-stokes, but no int32 fact covers its keys (`++currentRow`, `j * rowSize`), so removing it
needs range facts, not a small change.

## Merge with the branch of #9117 and main 93452ab2b8 (2026-12-25)

- One function, `parameterStore`, decides for declarations and closures where a parameter lives.
- splay ended with a trap in a `.ts` file since main reads JSDoc there: `/** @return {Node} */` on a method that direct
  calls run (#9045) counted as a flow of a dynamic value into `Node`. The result of such a method has the type of the
  facts, so the comment says nothing about it. A type that TypeScript itself reads is still checked. Test in
  `tests/issue-9045-sealed-calls.test.ts`.

## A function that hides a number (2026-12-26)

`hoistedVarStorage` looked the name up from the body and passed over a function there with the name of a `var` around it, whose number type the
cell then had: an invalid module for `var n = 5; … (function () { function n() {} … })()`. Only a `var` of the body itself counts now. Found by
random programs. Test in `tests/issue-9115-array-surroundings.test.ts`.
