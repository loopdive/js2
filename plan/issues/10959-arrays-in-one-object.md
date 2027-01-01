---
id: 10959
title: "A proven array is one object and its data, and `new Array(n)` takes its place at once"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9115, 9151, 9480, 10837, 10944]
---

# #10959 — Arrays in one object

## Problem

A proven array that can grow was three objects: the array itself (prototype, vector, other properties), its vector (length, data)
and the data. Every access went through all three. In addition, `new Array(n)` started with an empty vector and stored a hole at the
last index, which grew the data: a second allocation, with more room than needed.

storage of "Are We Fast Yet" makes 5,461 such arrays in each of 1,000 rounds and took 205 ms, V8 102. Built by hand in Wasm, 1,000
of its trees take 184 ms with three objects, 142 with data of the right size and 94 with one object less.

## Implementation Plan

- The struct of a growing array extends that of its vector: length and data come first, the array's own fields follow. A field of
  an IR class can be marked for this (`IrClassFieldDescriptor.isInline` in `src/ir/core/types.ts`); `growingArrayShape`
  (`src/ir/classes/sealed-shapes.ts`) marks the elements.
- `program-sealed-classes.ts` lays such a struct out. `class.get` of the marked field is the object itself, and `class.new` takes
  the length and the data of the vector that it is given (`emitVectorFields` in `src/ir/lowering/object-instructions.ts`). All
  other code for arrays stays as it is, since it asks for the vector and gets one.
- `new Array(n)` makes data of `n` holes at once: one more kind of vector helper, called `new-filled` (`src/ir/runtime/vector-callables.ts`, body in `src/runtime/wasmgc/values/vector-ranges.ts`).
- Code quality: no second way to read or write an array; the struct's second array is a value and no longer a function that fills
  it; one table says which vector helpers there are and which elements they take (`VECTOR_HELPERS` in
  `src/ir/runtime/contracts/manifest.ts`), and their features, their types and their declarations come from it; the helpers that make
  a vector share one body; the locals that lowering keeps by type have one helper. The layers do not grow.
- Done when storage gains, all array tests pass on both backends, and arrays of every kind of element, length and hole answer as
  in the JS engine.

## Result

storage of "Are We Fast Yet", built as the CLI does, five runs in turn in Node 25 on a busy machine, 2027-01-01, on top of #10944:
best 86 ms, V8 93. Without the optimizer 245 before and 126 after.

`tests/issue-10959-arrays-in-one-object.test.ts`: 13 programs on both backends, each of which names what its arrays hold, and the code
of `new Array(n)`.

## Review

A review with fresh context ran 97 programs in Node and here. What it and an older test found is fixed and in the test, which fails
without the fixes:

- Code that ends with a `throw` gets an object of its own where that is equal (`src/ir/passes/failing-code.ts`). It went on to use the
  vector of the first one, so that a `push` there was lost. It reads the vector again from its own object now.
- `typeof x === "object"` asked for the header that all structs had. An array has none any longer, so the structs of all arrays are
  in the list of `objectCarriers` (`src/ir/classes/sealed-units.ts`). Printing an object had trapped (`issue-9664-printed-structs`).
- Quality: one helper finds the field that is the object (`inlineFieldOf`), the number of fields of a vector comes from its type, the
  helper that makes a vector has a name of its own (`new-filled`) beside those that work on one, and no test can pass on an array of
  another kind.
