---
id: 9055
title: "An array of numbers that never leaves its function is allocated, and each access loads its address"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
goal: ir-full-coverage
sprint: current
related: [8369, 8530, 8886]
---

# #9055 — an array of numbers that never leaves its function is allocated, and each access loads its address

## Problem

The N-body benchmark holds its bodies in seven arrays of five numbers each:

```js
export function run() {
  const x = [0, 4.841431442464721, 8.34336671824458, 12.894369562139131, 15.379697114850917];
  …
  for (let step = 0; step < 25000; step++) … x[i] = x[i] + dt * vx[i];
}
```

Each is a vector of f64 (#8369): a header with the length and the address of the elements. The pass over the body pairs has 31
accesses, and each loads the address of its array from the header first. The engine does not move these loads out of the loop, since a
store to an element could change a header.

A small array in a hot loop has another cost: `const a = [x, x * 2, x * 3]` allocates in every pass.

## Implementation Plan

Number buffers (#8886) are what such an array needs. The backend lays them out at compile time, so an element has a constant address,
and `buffer.get` and `buffer.set` exist on both backends. They serve typed arrays of a module so far.

- New pass `src/ir/passes/static-arrays.ts`, after the last pass that joins or copies functions and before `narrowIntegers`. An array
  literal of f64 (`vec.new_fixed`) becomes a buffer when all its uses are `vec.len` and accesses with a proven index (`vec.get` and
  `vec.set` with `inBounds`). `vec.new_fixed` turns into a store for each element.
- One buffer serves all arrays that the literal makes, so two of them must not be in use at the same time. In one activation of the
  function they are not: the array is an SSA value, and one of a loop body lives for a single pass. Another activation can only start
  from code that runs between the literal and its last use. New `src/ir/analysis/unseen-code.ts` answers whether all of that is in sight:
  no instruction that may run code it does not name (`effectsOf`), and direct calls only to functions for which the same is true, and which
  do not call themselves. That is a `leastFixpoint` over the functions of the program.
- A literal of constants that nothing writes to needs no such proof. Its buffer has the elements as its contents, and no store is left.
- A generator or an async function keeps its arrays: it stops while another activation runs.
- No change of the front end or of a backend.

## Acceptance criteria

1. The tests' literals are buffers where one place is enough, and stay arrays where a function calls itself, directly or through another
   one or a `valueOf`, while the array is in use.
2. Random programs whose functions call each other, in circles too, answer as Node does on both backends.
3. N-body gets faster than V8, and none of the other five programs changes.
4. Code quality: one pass and one analysis, no new instruction, and no second notion of a number buffer.

## Result (2026-12-24)

Time compared with V8 running the same JavaScript, median ratio of modules run in turn, below 1.0 is faster than V8. "Before" is main
`1fa09cfc6` with #8998.

| Program | Linear before | Linear now | WasmGC before | WasmGC now |
| --- | --- | --- | --- | --- |
| nbody-sim | 1.04 | 0.86 | 0.84 | 0.86 |
| an array of four numbers in each pass of a loop | 1.23 | 0.51 | 0.71 | 0.50 |
| five constant weights in each pass of a loop | 1.32 | 0.62 | 1.01 | 0.63 |

N-body on WasmGC gets 2 % slower: the array is a global now, not a local, and the engine reads it for each access. The modules of the
other five wasm.fyi programs are byte for byte the same.

A function with 1,000 literals of three elements takes 17.5 s to compile instead of 14.4 s, since the stores of the elements are
instructions of their own now; with a call out of sight behind them, the time does not change.

## Limits

- A call of a runtime function such as `%` on two f64 counts as code out of sight, so an array in use around it stays an array.
- Arrays of a typed-array constructor in a function are objects of the realm, not vectors, so they do not get here.

## Tests

`tests/issue-9055-static-arrays.test.ts`: what becomes a buffer and what does not, and the answers of all programs on both backends.
