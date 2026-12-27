---
id: 9888
title: "Proven arrays: `slice` and `[...a]` copy the elements as a block"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [9115, 9480, 9848, 9850, 9872]
depends_on: [9872]
---

# #9888 — Proven arrays: `slice` and `[...a]` copy the elements as a block

Programs copy arrays all the time, to leave the old one as it is. Measured on 2026-12-26 (branch of #9872, Node 22, arrays of
100 numbers): a copy by `slice()` or `[...a]` and the sum of it take 1.8 to 3.6 µs, in V8 0.08. A single such copy also made
the proof of #9115 give up, so that the array and all that meet it became hash tables.

This is the first step of sharing arrays instead of copying them inside JavaScript and TypeScript programs (cause and effect
plan of 2026-12-26, part 2): a copy has to be a known operation before one can leave it out.

## Implementation Plan

- **Which code copies** is said in one place, `analysis/object-flow/array-copies.ts`: `...` in a literal, `map` and
  `slice`. The array that it makes is proven only if the ones it takes from are, as #9848 had it for `map`.
- **`slice`** has numbers as arguments, and the program leaves the species of arrays alone. If the new array is an ordinary
  one, because the program sorts it, say, the old one stays proven, but only without holes: nothing tells a hole from
  undefined in a proven array, and an ordinary copy would show the difference. `withHoles` follows them through `slice`.
- **`[...a]`** needs the iteration of arrays as it is. An ordinary literal cannot take the elements of a proven array, so
  that one is refused then. The parts are read in the order of the text, because a later one can change an earlier list.
- **At run time** (`classes/proven-array-copies.ts`) the vector is copied as a block, if both arrays hold the same kind of
  elements and nothing lies outside of the vector. Everything else goes one element after the other.
- `slice.externref` joins `slice.f64` for the arrays of other values. The place that a relative index names is one function
  for a word and for a number (`emitRelativePlace`).

Not here: `concat`, `filter`, `reduce`, `forEach`, `sort`, `join` on proven arrays. One of them on an array still refuses all
arrays that meet it, so they come next. Then leaving out a copy that nobody changes.

Acceptance: the programs of the test answer as in Node on both backends with exactly the named arrays proven; copies at least
five times as fast; one list of what copies.

## Test Results

µs per call, best of 15 runs of 100 calls, Node 22, one container, 2026-12-26:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `slice()` of 100 numbers and their sum | 0.09 | 2.45 | 0.34 | 2.39 | 0.34 |
| `slice()`, one store, the sum | 0.08 | 2.02 | 0.34 | 2.42 | 0.34 |
| `slice(10, 90)` and the sum | 0.08 | 1.90 | 0.25 | 1.86 | 0.26 |
| `[...a]` and the sum | 0.08 | 3.59 | 0.48 | 3.62 | 0.35 |
| 50 times `a = [...a, x]` | 2.1 | 23.8 | 3.3 | 26.7 | 2.6 |

The programs of `issue-9888-array-copies.test.ts` and random programs (`random-array-program.ts`, which now copies too) answer
as Node does on both backends.

## Review

A review with fresh context compared about 1,000 random programs, 420 with several copies of one function, 45 kinds of
holes in 14 uses, and 200 bounds of `slice` with Node, on both backends. It found one fault: `[...a]` alone, in a copy of a
function where the list is only ever null, compiled to a trap for all copies. Repaired, with a test. Also worked in:

- The proof visits refused copies from the last to the first. A chain of 2,000 copies takes 0.8 s instead of 2.6 s.
- A part of an array that lies in the vector is copied as a block also where the array has elements outside of it.
- `iteratedArray` has one contract, only the growing form can give a block, and names and comments say `slice` too.

Not repaired: a whole copy of an array with an element behind index 2^23 goes one by one, and takes 20 s for 20 million
places where a hash table takes 2 s.
