---
id: 9528
title: "An array pattern reads the elements of a proven array"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: destructuring
es_edition: ES2015
goal: performance
related: [9115, 9151, 9480, 9495]
assignee: "ttraenkler/claude-memory-release"
origin: "Thread 'Free memory statically, collect only leftovers', step 3: arrays that a function takes apart at once, 2026-12-25."
---

# #9528 — An array pattern reads the elements of a proven array

## Problem

`const [a, b] = pair(i)`, where `pair` returns `[i, i + 1]`, makes an ordinary array and iterates it. With `p[0] + p[1]`
instead of the pattern the array is a proven one (#9480): a single Wasm array, or no object at all after `wasm-opt`.
`proven-arrays.ts` takes every pattern for a use that such an array does not answer, and one in a parameter or in another
pattern made it give up all arrays of the program.

## Implementation Plan

- `src/ir/classes/pattern-parts.ts` moves to `src/ir/analysis/object-flow/`, where `proven-arrays.ts` can ask it. It also
  gives the value of a part of an array pattern, which is what the analysis gives for the iteration.
- `proven-arrays.ts`: a pattern that only gives names to elements reads `value[index]` for each of them. No code runs
  between the reads, so an array that grows answers it too. This needs an iteration as the language has it: nothing is
  stored under a symbol on `Array.prototype` or above it, and no `next` or `return` on the prototypes of its iterator, nor
  either on an object that the analysis does not know, which can be one of these. Any other pattern is a use of its value
  that such an array does not answer; the program's other arrays keep their form. All are given up only where
  `takenApart` finds no value: the heads of loops, `catch`, a pattern under a number, a computed key or a rest, a pattern
  in an assignment pattern.
- `functions.ts`: an `arguments` object has the iteration method of arrays, which the analysis did not know.
- `sealed-places.ts`, `sealed-facts.ts`: a part of an array pattern is an access of the array, with the same facts.
- `dynamic-binding-pattern.ts` reads the parts with that access, before it asks how to iterate.
- `onlyNamesParts` takes array patterns, also those of other iterables, so `sealed-callables.ts` gives a function with such
  a parameter a body for direct calls.

Acceptance: every answer as in JavaScript, also with holes, too few elements, null and changed iterators; the first program
below takes as long as with `p[0] + p[1]`. Quality: no second kind of access, and one place that says what a pattern reads.

## Result

Measured 2026-12-25 on a shared 4-core cloud box, Node 22, `wasm-opt -O3`, 1,000,000 passes, best of 9, against the parent
commit 8b94cdb6b. V8 takes 1.1 to 1.6 ns for each.

| ns for each pass | WasmGC before | after | linear before | after |
|---|---:|---:|---:|---:|
| `const [a, b] = pair(i)` | 137.5 | 3.9 | 214.9 | 5.9 |
| the same with `p[0] + p[1]` | 4.1 | 4.0 | 5.5 | 6.1 |
| `sum([i, 2])` with `function sum([a, b])` | 209.7 | 3.9 | 259.0 | 6.0 |
| `const [n, t] = both(i)`, a number and a text | 147.0 | 12.8 | 214.0 | 17.3 |

The programs get smaller: 46,552 to 14,812 bytes for the first on WasmGC, 65,693 to 29,493 on linear memory.

`tests/issue-9528-array-patterns.test.ts` compares 38 programs with Node, and the facts for each with a run in Node. The
random programs of #9480 have array patterns now. In the one of seed 7 no array of int32 is left, which its test asks
for, because its only one meets an array of other numbers in a pattern; seed 10 takes its place.

Simplified: `proven-arrays.ts` and `general-uses.ts` ask one function for the value that a pattern takes apart, and two
special cases for patterns are gone from the former.

### Limits

- Only programs with a constructor of their own, in one file, have proven arrays so far.
- A default, a rest or a pattern in the pattern, or one without a name, makes the array an ordinary one. So does an assignment: `[a, b] = [b, a]`.
- The elements of one array have one type together, so `[i, "ab"]` gives dynamic values.
- As before: a literal that a pattern takes apart at the same place, `let [c] = [1]`, has its own lowering, which does not
  ask for a changed iterator and refuses a later store of another type (`c = "x"`); and compiled code does not call a
  `return` that a program adds to the prototype of the array iterator. An index that is stored on `Array.prototype` through
  a value that the analysis does not know, as `new Proxy(Array.prototype, {})[1] = 0`, still escapes `inheritsIndexes`.
