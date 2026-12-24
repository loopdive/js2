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

- New pass `src/ir/passes/static-arrays.ts`, for each function behind `unrollAndJam`, which knows the accesses of vectors only. An
  array literal of f64 (`vec.new_fixed`) becomes a buffer when all its uses are `vec.len` and accesses with a proven index (`vec.get`
  and `vec.set` with `inBounds`). `vec.new_fixed` turns into a store for each element, so a literal of more than 256 elements that
  something writes to stays an array.
- One buffer serves all arrays that the literal makes, so two of them must not be in use at the same time. In one activation of the
  function they are not: the array is an SSA value, and one of a loop body lives for a single pass. Another activation can only start
  from code that runs between the literal and its last use. New `src/ir/analysis/reentry.ts` answers whether an instruction can start the
  function again: a direct call that leads back to it through the functions of the program (a `leastFixpoint` over them), or an
  instruction that may run code it does not name (`effectsOf`). `reachesSelf` of `inline-small.ts` answers neither: it follows direct
  calls only and starts at a function, not at an instruction.
- A literal of constants that nothing writes to needs no such proof. Its buffer has the elements as its contents, and no store is left.
- A generator or an async function keeps its arrays: it stops while another activation runs.
- No change of the front end or of a backend.

## Acceptance criteria

1. The tests' literals are buffers where one place is enough, and stay arrays where a function calls itself, directly or through another
   one, a closure or a `valueOf`, while the array is in use.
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

Loops over literal arrays, new time through old time, median of 41 runs in turn on a busy machine:

| Program | Linear | WasmGC |
| --- | --- | --- |
| product of matrices, 4 by 4 | 0.78 | 1.13 |
| product of matrices, 12 by 12 | 0.88 | 1.03 |
| filter with 32 weights | 0.78 | 1.02 |
| cosine transform of 8 numbers | 0.76 | 1.01 |

A function with 400 literals of three elements takes as long to compile as before.

## Limits

- A module gets larger, since the stores of the elements are instructions of their own now. Before any optimization: 400 literals of three
  elements 50,077 to 66,932 bytes on linear memory and 34,102 to 38,645 on WasmGC, one literal of 200 elements 4,660 to 5,598 and 2,065
  to 3,560.
- A store to an array stays, also where a later pass removes all reads of it.
- A call of a runtime function such as `%` on two f64 counts as code out of sight, so an array in use around it stays an array.
- Arrays of a typed-array constructor in a function are objects of the realm, not vectors, so they do not get here.

## Review

A review with fresh context ran about 190 programs of its own and 2,100 random ones and found no wrong answer. What it found is fixed:

- Loops over literal arrays ran up to 1.8 times slower, since the pass came before `unrollAndJam`, which does not know buffers. It comes
  behind it now.
- On linear memory a literal of 130,000 constants did not compile (`Math.min(...contents)`). It does now, to 1.0 MB instead of 2.6 MB.
- Written literals of thousands of elements made the module 37 % larger. They stay arrays now.
- Any function that calls itself kept an array on the heap, also where it does not lead back to the function with the array.
- Ten deliberate mistakes in the two modules passed the tests. Each of the 18 tried now fails one.

## Tests

`tests/issue-9055-static-arrays.test.ts`: what becomes a buffer and what does not, the answers of all programs on both backends, and
constructed IR for what no program compiles to today. 600 random programs of functions that call one another, also in circles, answer as
Node does.
