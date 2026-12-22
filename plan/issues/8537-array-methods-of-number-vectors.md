---
id: 8537
title: "Array methods of number vectors, with their callbacks put in place"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8369, 8382 (PRs 8461 and 8463).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: new focus on arrays and number loops, steps 3 and 4"
---

# #8537 — Array methods of number vectors, with their callbacks put in place

## Problem

https://github.com/loopdive/js2/pull/8461 lays an array out as a sequence of `f64` when it provably holds only numbers and
never leaves its function. Any method but `push` ends that proof (`isProvenUse` in
`src/ir/dynamic/source-number-vectors.ts`), so none of the nine array benchmarks gains, although all their arrays hold only
numbers and stay in one function.

## Implementation Plan

The session that owns these modules agreed on 2026-12-22 that this is built here, on top of its branch.

1. **The proof admits methods.** One table in a new module next to `source-number-vectors.ts` says for each method what its
   arguments must be, whether its result is a number, a vector or nothing, and whether it changes the length: `pop`,
   `indexOf`, `includes`, `slice`, `reverse`, `fill`, `map`, `filter`, `reduce`, `forEach`, `find`, `some`, `every`, `sort`.
   A result that is a vector (`map`, `filter`, `slice`) joins the proof as a new group.
2. **Callbacks.** A function literal given directly to such a method is put in place: its body becomes the body of the loop,
   its parameters locals. Conditions: it does not use `this` or `arguments`, is not a generator or async, and the vector is not
   written while the loop runs. Where a callback changes the array, the array stays a realm array.
3. **Loops without a callback** (`indexOf`, `reverse`, `slice`, `fill`) are neutral operations on sequences, so that linear
   memory can take 16 bytes at a time later (#8495).
4. `pop` and `find` can answer `undefined`: allowed only where the use tells it from a number, as #8369 does for a missing
   element.

### Target structure

| Module | What it does |
| --- | --- |
| `src/ir/arrays/vector-methods.ts` (new) | The table, and nothing else that names a method: arguments, callback, result, effect. It lies under `arrays/`, because the element inference there asks it as well as the proof. |
| `src/ir/functions/in-place-callback.ts` (new) | Which function literals can be put in place, by their syntax alone: the inference and the proof read their bodies as code of the function around them. |
| `src/ir/dynamic/vector-method-calls.ts` (new) | The proof of one call: its arguments, its callback, its result. `source-number-vectors.ts` keeps the groups and asks here. |
| `src/ir/arrays/vector-method-lowering.ts` (new) | The IR of the methods, one function each, keyed by the names of the table. `indexOf` and `includes` keep `array-methods/vec-search-join.ts`, `push` keeps `tryLowerVecPush`. |
| `src/ir/arrays/vector-merge-sort.ts` (new) | The sort: the merge sort of the realm Array on two f64 sequences. |
| `src/ir/arrays/place-loops.ts` (new) | Loops over the indices of a vector, for the two modules above. |
| `src/ir/array-methods/relative-index.ts` (new) | The index a method counts from the end when it is negative, taken out of `vec-search-join.ts` for `slice` and `fill`. |
| `src/ir/lowering/in-place-callback-lowering.ts` (new) | A callback's body at the place of its call: parameters bound, `return` a branch out of a labelled block. |
| `src/ir/runtime/vector-callables.ts` and its users | The helper family gets an operation besides its element: `elem-set`, `slice`, `fill`, `reverse`. The three new bodies are neutral code in `src/runtime/wasmgc/values/vector-ranges.ts` (new). |
| `src/ir/strings/string-encoding-writes.ts` (new) | Taken out of `from-ast.ts` unchanged but for the callbacks put in place, to stay below the size limit. |

A callback put in place creates no function value and captures nothing: what it reads and writes are locals of the function
around it (`functions/function-hoisting.ts`), not cells.

Order: the table with the methods without a callback, then the callbacks, then `sort`.

Quality: `READ_OR_PUSH_METHODS` in `array-element-inference.ts` goes into the table; no second list of method names stays.

### What the proof assumes today and a method can break

Named by the session that wrote the proof, read from the code and not yet tried with programs. Each becomes a test.

- `number-vector-elements.ts` assumes that only `push` and element stores change the array. `leastLengthBefore`, `isGapless` and
  `countedLoopProvesElementRead` must notice a `pop`, also one inside the loop or the callback.
- `readsNumber` answers yes for every method call on a vector, because today only `push` exists. Wrong for `slice`, `map`,
  `filter`, `reverse`, `sort` (arrays), `forEach` (undefined), `pop` and `find` (number or undefined).
- `isConsumedAsNumber` admits an element as an argument of any method of a vector. In `a.reduce(f, b[9])` a missing element is
  `undefined`, not NaN.
- A callback can reach the array by its name or by its third argument (the fourth for `reduce`). `forEach`, `map`, `filter` and
  `reduce` read the length once and skip indexes that are gone; `find` does not skip them.
- A store behind the end fills the gap in a vector. `forEach`, `map`, `filter`, `reduce` and `indexOf` skip holes, so they need
  `isGapless`.
- `sort` without a comparison function compares as text.
- `slice`, `map` and `filter` make a new group; `reverse` and `sort` return the same array.
- Check that `arrayPrototypesArePristine` covers the new method names, `constructor` and `Symbol.species`.

### Acceptance

- `array/*` at most 5 times as long as V8 on both backends.
- Random programs agree with JavaScript, also with NaN, -0, an empty vector, and a comparison function for `sort` that is not
  consistent.
- A method the table does not name keeps the realm array, with the result of today.
- Quality: the table is the only place that knows the methods.

## Baseline

2026-12-22, commit c1da842ce1 (the merge before this change), Apple M-series, `scratchpad/arr/v8.mjs`, five rounds in turns with
V8, milliseconds of one `run`:

| Benchmark | V8 | WasmGC | linear |
| --- | ---: | ---: | ---: |
| find | 0.278 | 45.2 (163×) | 22.9 (83×) |
| forEach | 0.080 | 2.76 (35×) | 2.34 (29×) |
| indexOf | 1.04 | 511 (492×) | 297 (286×) |
| map-filter | 0.114 | 7.22 (63×) | 5.53 (49×) |
| push-pop | 0.884 | 44.6 (51×) | 36.3 (41×) |
| reduce | 0.749 | 47.6 (64×) | 38.5 (51×) |
| reverse | 5.76 | 2335 (405×) | 1661 (288×) |
| slice | 0.0144 | 6.96 (484×) | 5.81 (404×) |
| sort-i32 | 0.500 | 54.3 (109×) | 37.3 (75×) |

