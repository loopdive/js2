---
id: 10800
title: "Typed arrays stay memory of numbers where the program asks for more than their numbers"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [10028]
related: [10416, 10719, 10757]
layer-budget-allow-middle:
  count: 299
  reason: "2027-01-01: four questions, mixed kinds, lists and printing of typed memory are new; 1.7 to 2 times faster three.js raycasts"
---

# #10800: Typed arrays stay memory of numbers where the program asks for more than their numbers

## Problem

In a three.js app, `raycast` takes about 8 times as long as in V8 and `geometry` 4 times. No typed array of the app is memory of numbers
(#10028), so each `this.array[index * this.itemSize]` is a general property read. One use too many refuses an array, and the class
`BufferAttribute` has all of these, most of them in code that never runs in a frame:

```js
switch (array.constructor) { case Float32Array: return value; … }   // normalize
{ type: this.array.constructor.name, array: Array.from(this.array) } // toJSON
if (Array.isArray(array)) throw new TypeError("…");
super(new Float32Array(array), itemSize);                            // made of a list
console.error("…", this);                                            // prints the geometry
```

And one class stands for `Float32Array`, `Uint16Array` and `Uint32Array`, so `this.array` has several kinds.

Ceiling, with the app simplified by hand until every typed array was proven (2026-12-31): 2 to 3 times faster.

## Implementation Plan

- **Questions** (`analysis/object-flow/memory-questions.ts`): `array.constructor`, `Array.isArray(array)`, `Array.from(array)` and
  `Array.prototype.slice.call(array)` are answered from the memory. `NumberMemoryUses` accepts them while the prototypes keep their `constructor`
  and iterator (`keepsTypedArrayMembers`).
- **Several kinds in one place** (`mixed` in `array-forms.ts`): all of them keep their numbers in a vector of f64s, and the struct says of which
  kind it is. A read is the load of an f64. A store rounds to the kind (`number-memory-access.ts`), which needs no test where one kind is
  possible. Not for `Int8Array` and `Uint8Array`, which would take eight times their memory and can be whole files.
- **Made of a list**: `new Float32Array(list)` copies the numbers of a proven array. For any other built-in list the constructor of the language
  makes an ordinary typed array, whose numbers go into the memory. The object flow no longer says that the constructor enumerates the list: its
  row iterates it already.
- **Printing**: the view of a print call (#9664) makes an ordinary typed array of the memory.
- Where a program has no structs for its objects, typed arrays of which such a question is asked stay ordinary, as before, and with them those
  that share a place with one (`isOnlyMemory`). The others keep their memory.
- Known limit: a vector of f64s has at most 134 million elements, so a longer `Float32Array` or `Int32Array` (half a gigabyte) in a mixed place
  throws the RangeError of a length that is too large.

What the change reuses: `arrayToFill`, `provenElements`, `placeLoop`, `throwIfNullish`. What it folds: the two maps of `source-number-buffers.ts` by
nullability are one, `lowerCheckedLength` has one caller for both sources, and the checks for `iteratesByIndex` moved into `NumberMemoryUses`.

### Acceptance

- Same answers as the JS engine on both targets for each question, each kind and each rounding, and for programs that replace a constructor, an
  iterator or `slice`. What `proven-arrays.ts` states holds in the engine (`checkArrays`).
- Quality: each question has one place in the analysis and one in the lowering, and no store or load asks whether a memory is mixed.

## Result

Six tasks of a three.js app without animation (tree-shaken, `wasm-opt -O3`), main 32bf50f12d against this change, 2027-01-01, least ms of a run,
Node 25 on a shared machine:

| Task | WasmGC before | after | linear before | after | V8 |
| --- | --- | --- | --- | --- | --- |
| raycast | 32.3 | 18.6 | 29.3 | 17.9 | 3.5 |
| geometry | 4.3 | 2.2 | 3.8 | 2.1 | 1.2 |

Left for `raycast`: `attributes.position` is a read by name in a dictionary, and `new (c ? A : B)(…)` in `setIndex` makes no struct.
