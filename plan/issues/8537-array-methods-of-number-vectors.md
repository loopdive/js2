---
id: 8537
title: "Array methods of number vectors, with their callbacks put in place"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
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

Quality: the table is the only list of the methods of a number vector, and `push` is told by its effect there. What every lane
lowers on a vector of any type (`push`, `indexOf`, `includes`, `join`) is a set of its own beside it, because a number vector has
no `join`.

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
- Random programs agree with JavaScript, also with NaN, -0 and an empty vector. With a comparison function for `sort` that is not
  consistent, the result is some order of the same elements.
- A method the table does not name keeps the realm array, with the result of today.
- Quality: the table is the only place that knows the methods of a number vector.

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

## Result

2026-12-23, before is the state of the dense arrays (#8536), measured in turns with V8 on a machine under load, ms of thread CPU
time per run. All nine benchmarks are at most 3.5 times as long as V8 on both backends, five of them about as long or shorter.

| Benchmark | V8 | WasmGC before | WasmGC | linear before | linear |
| --- | ---: | ---: | ---: | ---: | ---: |
| find | 0.256 | 8.091 | 0.322 (1.3×) | 6.554 | 0.336 (1.3×) |
| forEach | 0.035 | 0.380 | 0.051 (1.5×) | 0.351 | 0.053 (1.5×) |
| indexOf | 1.015 | 36.227 | 3.525 (3.5×) | 33.170 | 3.505 (3.5×) |
| map-filter | 0.105 | 0.612 | 0.089 (0.8×) | 0.588 | 0.093 (0.9×) |
| push-pop | 0.648 | 3.650 | 0.652 (1.0×) | 3.344 | 0.572 (0.9×) |
| reduce | 0.638 | 4.388 | 0.653 (1.0×) | 3.894 | 0.597 (0.9×) |
| reverse | 5.476 | 66.298 | 4.707 (0.9×) | 74.541 | 5.095 (0.9×) |
| slice | 0.014 | 0.345 | 0.021 (1.5×) | 0.424 | 0.018 (1.3×) |
| sort-i32 | 0.537 | 3.022 | 0.686 (1.3×) | 2.886 | 0.675 (1.3×) |

- Linear memory after 24 runs in one instance: 16 to 17 MB for each benchmark (16 MB is the first growth); `find` needed 48 MB
  before.
- Acorn: 23/23 files and 2/2 API cases on both backends. Its modules are byte for byte those of before.
- The benchmarks without a number array: raw modules lose one duplicate check (13 or 14 bytes), with `-O3` they are the same.
- Random functions (0 to 33 elements, one to three methods, with NaN, -0, infinities and every kind of index, callbacks with
  `try` and `for-of` over text) answer what V8 does on both backends: 2,880 functions, in 2,400 of them every array is a vector.
- An element that is one of two numbers (`a.push(i % 2 ? 1 : 0)`, `map((x) => (x > 2 ? 1 : -1))`,
  `sort((x, y) => (x < y ? -1 : 1))`) counts as a number, so these arrays are vectors, too.
- `forEach` was between 3.5 and 5.6 times as long on WasmGC until the array got its full size at once: the plan for a counted
  loop of pushes knew `i++`, not `i = i + 1` (`incrementedByOne` in `shared/binding-writes.ts`, now also asked by the string
  builder).
- 32 mistakes were put into the change, one at a time. The tests notice 29. Two of the others showed conditions without effect,
  which are gone. The last one is the text-encoding fact of a string that a callback writes (`string-encoding-writes.ts`): no
  backend reads that fact today, so no program can show it.

### What keeps the realm array

Each of these gives today's result, and none is made worse:

- `pop` on an array with a second name, for example `const b = a.reverse(); b.pop();`.
- An element of the array read inside a callback (`a.map((x, i) => a[i + 1])`), and a `reduce` of another array inside one
  (`a.forEach((x) => { n += b.reduce((s, y) => s + y, 0) * x; })`, which makes both realm arrays): the checker gives these values
  the type `any` (issue 8702).
- A comparison function that answers a Boolean (`(x, y) => x > y`).
- A callback that is not a function literal at the call, uses `this`, `arguments` or `with`, contains a function of its own, has a
  parameter with an initializer, or writes its parameter.
- A callback that reads a `let`, `const` or class declared behind the call.
- An array filled with the result of a call (`a.push(Math.sin(i))`).

### `sort` with a comparison function that contradicts itself

ECMAScript leaves the order open for `(x, y) => (x > y ? 1 : 0)` or `() => 1`. V8's order comes from its own algorithm, ours from a
merge sort, before and after this change alike: `0,2,4,1,3` stays as it is in V8 and becomes `0,1,2,3,4` here. The random
programs use consistent functions only.

### A push in a condition, found by the review of #8665

`a[0] = c > 2 ? a.push(5) : 0` lost the value: `vec.set` takes the data of its vector, then evaluates the value, and a push that
grows the vector gives it new data. The value of such a condition is a proven number only since this change, so no earlier state
had it. The same for `+=` and for a push behind `&&`.

The order of evaluation takes "operands run before their consumer" for granted, in the scheduler, in its independent check and
for nested blocks. An element access is the exception, and `canRunInside` (`src/ir/analysis/effects.ts`) says so in one place for
all three: an operand that writes is evaluated before the access. Four programs in `issue-8537-number-vector-methods.test.ts` and
one test of the check in `issue-2134.test.ts` cover it. All 96 benchmark modules stay byte for byte the same.

### Found on the way, not part of this

- `throw a.some(…)` is caught as a number by the ordinary pipeline, which this change does not touch. The Prepared path answers
  right.

- A call like `Math.sqrt(4)` traps once the program stores into the result of `slice()` by a computed index, on `main` too
  (issue 8724).
- With `Array[Symbol.species]` defined by the program, `a.slice(1)` on a realm array traps (`unreachable`) on both backends. The
  same without this change.
- The realm array refuses some programs that call `sort` after `pop`. The same without this change. (Its missing `fill` is
  issue 8581.)
- `const x = a.pop()` is a boxed value even where `x` is only compared with `undefined` and then used as a number.
