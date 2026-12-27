---
id: 10028
title: "Typed arrays in fields and in parameters of methods keep their fast memory"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed arrays, classes
es_edition: multi
goal: ir-full-coverage
depends_on: [9091, 9115, 10010]
related: [9566, 9978]
origin: "Project lead, 2026-12-26: loops over objects should divide between threads too"
---

# #10028 — Typed arrays in objects

## Problem

A typed array that only variables and plain functions hold is a vector of its numbers (#9091). One that a field holds, or
that a method gets, is an object of the realm: each access goes through a function that looks at its kind, its buffer and
its bounds. So `this.data[i]` is 5 to 40 times slower than in V8, and no such loop can be divided between threads (#10010).

Median time in ms, Node 25.9, `optimize: 3`, 2026-12-27, 25b5b2aed8 (`.tmp/ta/speed.mts`):

| Program | V8 | linear | standalone |
|---|---|---|---|
| matrix class, `get` and `set` | 2.08 | 65.08 | 59.09 |
| blur of a grid in a method | 1.70 | 26.99 | 28.66 |
| particles, one array per value | 1.13 | 30.96 | 30.95 |
| buffers handed to a method | 1.75 | 69.98 | 110.01 |
| bytes with a cursor | 0.77 | 4.36 | 3.68 |
| the blur as a plain function, for comparison | 1.38 | 0.83 | 1.29 |

## Implementation Plan

The object flow (`analysis/object-flow/`) already knows which arrays reach a field or a parameter. It proves ordinary
arrays there (#9115). Typed arrays become a third form of those, and the code for their elements is the one of #9091.

| Step | Where |
|---|---|
| A typed array is proven if it is only read, stored into, filled, copied and handed on | `proven-arrays.ts`, new `number-memory-uses.ts` beside it |
| It is a struct with one slot, the vector of #9091, so references, null, tests and results need nothing new | `sealed-shapes.ts`, new `classes/proven-typed-arrays.ts` |
| What memory an expression holds is asked of the object flow too | `source-number-buffers.ts` |
| Its elements, `length`, `fill` and `set` | existing: `number-buffer-lowering.ts`, `number-buffer-writes.ts` |
| `y * this.width + x` needs no f64, although three int32 can pass 2^53 | new `analysis/index-numbers.ts`, asked by `wide-values.ts` |
| A method that accesses an element is small enough to copy: what tests the index is not counted | `passes/inline-small.ts` |

- **One array has one form.** Arrays that only plain functions pass on stay bare vectors: the object flow leaves those of
  `typed-array-flow.ts` alone. Where it has proven an array nevertheless, a group with it is not a vector.
- **A key that is `undefined`** (`counts[bytes[i]]++`, where `bytes[i]` may be missing) names a property of the array.
  That may be stored or read, but not both, so that nothing can tell that there is none.
- **A field that is `null` first** is read as before: the error comes after the key and the value are evaluated.

Quality criterion: no second lowering of element accesses, and no new kind of value outside `sealed-shapes.ts`.

### Acceptance

- `tests/issue-10028-*.test.ts`: both backends against Node, and the claims of the analysis against a run.
- The programs above at most 1.5 times as slow as in V8, but for what is explained here.
- Loops over such arrays are divided between threads.

## Result

Median time in ms, the best of three runs each on f044b0e13f with this change, 2026-12-27 (`.tmp/ta/speed.mts`, a busy cloud
machine):

| Program | V8 | linear | standalone |
|---|---|---|---|
| matrix class, `get` and `set` | 2.11 | 5.43 | 3.72 |
| blur of a grid in a method | 1.83 | 2.62 | 4.40 |
| particles, one array per value | 1.09 | 1.59 | 1.03 |
| buffers handed to a method | 1.77 | 1.85 | 1.10 |
| bytes with a cursor | 0.77 | 1.01 | 1.58 |
| the blur as a plain function, for comparison | 1.45 | 0.85 | 1.34 |

- **The matrix is 1.8 to 2.6 times as slow as in V8, and the blur on standalone 2.4 times.** Each pass of these loops reads
  `this.n`, `this.data`, the length and the vector of the objects again, with tests for null. Moving these in front of the
  loop is a step of its own: a first attempt failed because the tests for null are no operations that
  `hoist-invariants.ts` can move. The cursor of the bytes is an f64 on standalone (2.1 times), as nothing bounds the field.
- **198 programs of the glorp suite** (functions and typed arrays, hardly any class), linear: 192 have the same code. Of
  the other six, `document-edit-path` takes 3.6 ms instead of 9.3, and none is slower. Total size -0.04 %. Standalone:
  two differ, the same one takes 4.1 ms instead of 9.3.
- **Threads:** a field copied to another, the length of a field as the bound, fields that change places, parameters of
  methods, rows and columns, an element read by a method, and a field that was null at first.

### What was found on the way

- `slice` and `map` of a typed array in a field gave ordinary arrays: `kindAtFirst` in `proven-arrays.ts` now answers for
  typed arrays alone.
- A counted loop left out the test of an index although a function it calls stores another array into the variable:
  `isProvenInBoundsIr` asks the ranges for these arrays, not the names.
- The length of a vector is no constant: it is computed inside the test of an index that may be missing. Where an i64
  takes the place of that whole test (`widen-integers.ts`), what its branch computes now comes with it.
- An integer that a method reads was handed on as the dynamic value, and no loop with one is divided between threads. It
  is a number that may be missing instead.
- On linear memory a comparison and a `select` make every NaN of a float32 the canonical one, instead of ten
  instructions on its bits.

- The copy for the usual turns of a loop ([#10111](10111-array-loops.md)), which landed in between, is left by its tests,
  so no loop with a test for null was divided any more. With `threads`, a loop whose tests answer the same in each turn
  gets none: the division has them asked in front as well.
- js2's own library writes bytes through functions whose body never runs, because the compiler puts a call of the host in
  its place (`__js2b_store_bytes`). The body says nothing of what becomes of the array, so an array that gets there keeps
  the form of the realm.

### Not proven, and as slow as before

- An array in a place that holds arrays of several element types, also the parameter of one function that gets both.
- `for (const x of this.data)`, patterns such as `const { length } = this.data`, `this.data?.[i]`, and methods other than
  `fill` and `set`.
- Views of a buffer, and arrays that a `Map` holds.
- An array that is stored into and read under a key that may be undefined.
- An array made of a literal with a hole, of an iterable, or of another array.

### Checks

- Both backends against Node: `tests/issue-10028-*.test.ts`, random programs with typed arrays in objects, a program in
  TypeScript (`this.b![i]`, `as`, optional fields) and one of two modules.
- The parser Acorn with a program that parses its own source: the same bytes and the same compile time.
- `issue-10028-indexes-past-int32.test.ts` proved too little at first: with a bound of `index-numbers.ts` taken out it
  still passed. Now each bound has a program that answers wrongly without it.
- A review with fresh context (about 90 programs) found one fault, a literal with a hole in a field, and ten points about
  the code. All are changed but for one: arrays that are never null are opened before the stored value is evaluated, the
  others after it. The language asks for that order, and opening all of them late made one program 1.5 times as slow.
