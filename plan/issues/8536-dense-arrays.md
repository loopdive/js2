---
id: 8536
title: "Dense arrays: elements in a sequence, reached by their integer index"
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
area: runtime
language_feature: arrays
es_edition: multi
goal: performance
# Its parent 8529 is in the docs PR of this lane.
# Not on main yet: 8396, 8409, 8479 (packed arrays on WasmGC).
related: [7354, 8126, 8379]
depends_on: [8552]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Project lead, 2026-12-22: new focus on arrays and number loops, step 2"
---

# #8536 — Dense arrays: elements in a sequence, reached by their integer index

## Problem

A realm array is an ordinary object: each element is an entry in its hash table, under the text of its index
(`src/runtime/wasmgc/values/realm-array-bodies.ts`). The profile in #8529 shows what that costs: 49 to 90 % of the time of the
array benchmarks on linear memory, 42 to 96 % on WasmGC, and 54 to 99.9 % of the memory for index strings.

## Implementation Plan

### Storage

An array is a subtype of the object (`$RealmArray`) with three more fields:

- `elements`: a sequence of values with room to grow, or null. With null the array is what it was before.
- `size`: how many elements there are.
- `lengthEntry`: the entry of `length` in the table, so that nothing has to search it.

The sequence of a new array has room for its elements, but for 16 at most: many a `new Array(1000)` never holds that many. A
full sequence doubles; in an array that is longer than its elements, and so is being filled, it grows eightfold up to the length.

While `elements` is there, the array is **dense**: its own index properties are exactly 0 to `size - 1`, each an ordinary data
property (writable, enumerable, configurable) that lies in the sequence and not in the table. The array is extensible, and its
`length` is writable, a small integer and at least `size`. So `new Array(8)` is dense with no element, and a push after it
is not. `length` stays an entry of the table and is written with every change, as a small integer without allocation.

**Whatever does not fit makes it an ordinary array for good.** One function, `expose`, moves the elements into the table. It is
called by

- the search for an own entry (`findOwn`), when it found nothing, the object is an array and the key is the index of an
  element. So code that knows only the table never misses an element. A hit pays nothing, a miss one type test;
- whatever changes more than a value: defining with other attributes, `preventExtensions`, `seal`, `freeze`, a hole.

"For good" has a price: one read by text, such as `a.hasOwnProperty(0)`, `for (k in a) a[k]` or
`Object.getOwnPropertyDescriptor(a, 0)`, makes every later read as slow as it was before. 200,000 reads of 2,000 elements take
13.8 ms instead of 1.4 ms on WasmGC and 13.3 ms instead of 1.2 ms on linear memory (2026-12-23, machine under load). No
array benchmark does that. A search that reads an element without moving any is
possible, but every caller of the search expects an entry of the table.

### Operations

They take the index as a number (#8552) and answer for a dense array before the key is formed:

| Operation | Element, `i < size` | `i = size` | Otherwise |
|---|---|---|---|
| read | from the sequence | Get | Get with the text of the index |
| has | true | HasProperty | HasProperty |
| write | into the sequence | append, if no prototype holds an index | Set |
| create (results of `map`, `filter`, `slice`, literals) | into the sequence | append | ArrayDefineOwnProperty |
| delete | the last one goes, any other: ordinary array | nothing to do | nothing to do |

`push`, `pop`, `shift` and `length = n` work on the sequence too. `shift` moves the elements down by one with one copy, where
the array has no hole; otherwise the generic algorithm runs. "No prototype holds an index" is asked anew each time. The answer is
kept as long as neither `Array.prototype` nor `Object.prototype` got a new key.

### Modules

| Module | Change |
|---|---|
| `runtime/wasmgc/values/dense-array-bodies.ts` (new) | the invariant, `expose`, append and the search, in neutral operations: one runtime for both backends |
| `backend/wasmgc/resources/native-dense-arrays.ts` (new) | the type and the functions as resources of the realm |
| `index-operation-bodies.ts` | the table above |
| `one-step-access-bodies.ts` (was `array-tail-read-body.ts`) | `push`, `pop`, `shift` and the reads at the end use the sequence; their own search for the last entry goes, and so does the older `try-array-index-read`: `get-index` reads every element |
| `realm-string-split.ts`, `realm-regexp-result.ts`, the key lists, `JSON.parse` | they append to the array they make |
| `realm-array-bodies.ts` | ArrayCreate makes the subtype, ArrayDefineOwnProperty stores a full data property |
| `object-key-bodies.ts`, `builtin-function-property-bodies.ts` | the search asks an array on a miss, own keys list the indices of a dense array |

### Risks

- **The passes on property layouts.** They give up when a function they do not know writes a table. Creating an array did,
  and Acorn took 20 to 30 % longer on both backends with every test green. So the table of a new array comes into being with
  its entry, and `tests/issue-7981-prepared-receiver-layout.test.ts` now makes an array.
- **Packed arrays on WasmGC** (PRs 8425, 8434, 8493) do the same for short arrays: whoever lands second adapts. Announced in
  #7526.
- **A changed prototype, the order of keys, a callback that changes the array:** the operations look at the array anew each time.

### Acceptance

- `array/*` on both backends clearly faster, no other benchmark slower, time and memory measured before and after in turns.
- Random programs agree with JavaScript on both backends: holes, getters on indexes, frozen arrays, indexes on prototypes,
  `length` made shorter and longer, keys such as `"01"`, `-0`, `1.5`, `4294967295`, changes from inside a callback.
- Acorn 23/23 files and 2/2 API cases on both backends, not slower.
- Quality: one module knows the invariant, `expose` is the only way out, and no operation reads elements a second way.

## Result

2026-12-22, Node 25.9.0, Apple silicon, machine under load. Before is eab8e6d9cd (without #8552), after is 8361226a77.

**Time** (ms of thread CPU per run, before and after in turns, median)

| Program | V8 | WasmGC before | after | Linear before | after |
|---|---|---|---|---|---|
| `array/find` | 0.260 | 52.9 | 8.31 | 26.4 | 7.02 |
| `array/forEach` | 0.041 | 2.76 | 0.396 | 2.23 | 0.363 |
| `array/indexOf` | 1.023 | 543 | 34.5 | 473 | 31.4 |
| `array/map-filter` | 0.143 | 7.12 | 0.633 | 5.49 | 0.567 |
| `array/push-pop` | 1.852 | 66.1 | 4.05 | 36.1 | 3.34 |
| `array/reduce` | 0.751 | 54.8 | 4.83 | 40.7 | 3.80 |
| `array/reverse` | 5.643 | 2329 | 35.3 | 2107 | 38.9 |
| `array/slice` | 0.014 | 6.37 | 0.264 | 5.59 | 0.322 |
| `array/sort-i32` | 0.589 | 65.3 | 3.00 | 36.8 | 2.77 |
| `mixed/csv-parse` | 0.340 | 3.05 | 1.92 | 3.48 | 2.22 |
| `mixed/fibonacci` | 0.108 | 0.572 | 0.572 | 0.634 | 0.638 |
| `mixed/matrix-multiply` | 0.224 | 18.3 | 0.709 | 13.5 | 0.920 |
| `mixed/sieve` | 1.149 | 123 | 3.09 | 77.3 | 2.91 |
| `mixed/text-search` | 0.265 | 1.88 | 1.67 | 1.50 | 1.22 |

The ten string benchmarks take 0.45 to 1.00 of the time on WasmGC and 0.51 to 1.03 on linear memory; `split` gains most, the
two at 1.03 (`concat-long`, `concat-short`) are the shortest.

Acorn parses itself, two series of 40 rounds: WasmGC 46.6 to 41.7 ms and 45.2 to 42.2 ms, linear 39.4 to 37.4 ms in both.

**Memory.** WasmGC: MB allocated by one run. Linear: size of the memory after 24 runs in one instance (`reverse`: 6 runs).

| Program | WasmGC before | after | Linear before | after |
|---|---|---|---|---|
| `array/find` | 66 | 35 | 112 | 48 |
| `array/forEach` | 2.75 | 1.04 | 16 | 16 |
| `array/indexOf` | 305 | 0.25 | 624 | 16 |
| `array/map-filter` | 5.96 | 1.87 | 16 | 16 |
| `array/push-pop` | 22.9 | 2.0 | 49 | 16 |
| `array/reduce` | 31 | 10.1 | 48 | 16 |
| `array/reverse` | 611 | 0.25 | 1,232 | 16 |
| `array/slice` | 8.66 | 0.31 | 16 | 16 |
| `array/sort-i32` | 34.8 | 0.80 | 80 | 16 |
| `mixed/csv-parse` | 5.86 | 3.97 | 16 | 16 |
| `mixed/matrix-multiply` | 16.4 | 0.24 | 48 | 16 |
| `mixed/sieve` | 36.1 | 2.0 | 80 | 16 |

**Size of Acorn** without `wasm-opt`: WasmGC 2,979,437 to 2,971,856 bytes, linear 4,209,083 to 4,144,669 bytes.

**Correct**

- `tests/issue-8536-dense-arrays.test.ts` compares both backends with JavaScript, 362 of 362. `ARRAY_SEED=<n>` makes other
  random programs: the seeds 1, 2, 7, 4711 and 1591719 agree. Seed 4711 found a program that aborted, `delete a[4294967295]` on an array
  without elements. It is fixed and has a test of its own.
- 20 mistakes were put into the dense runtime, one at a time. The tests notice 16. The other four:
  - The [[Prototype]] of Object.prototype was tested. It is null for good, so that test is gone.
  - No program can give an array another [[Prototype]] yet (`Object.setPrototypeOf`, `Reflect.setPrototypeOf` and
    `Reflect.construct` of an array are refused or a run-time abort). The test stays: without it the first of them to arrive
    would skip a setter.
  - The define of an element that is there: its callers look the property up by its key first, which moves the elements into
    the table. That branch is gone; the define then goes the ordinary way.
  - The remembered read of a key that names an element (`hinted-data-get.ts`). Its callers ask `js.object.has` first, which
    moves the elements too. The test stays, with that reason: #8624 wants to do without the question, and without the test
    the read would then answer a prototype's property.
- Acorn 23/23 files and 2/2 API cases on both backends.
- 805 programs of the backend comparison (`scripts/prepared-backend-parity.mts`): 764 the same on both backends, 41 refused by
  both, none different.

**After the review (2026-12-23).** `new Array(n)` had room for up to 65,536 elements at once, and 10,000 times
`new Array(100000)` with one element each ran linear memory out of space. ms per run (median of 7, wall clock, machine under
load), before (#8552) and now:

| Program | WasmGC before | now | Linear before | now |
|---|---|---|---|---|
| 10,000 × `new Array(100000)`, one element | 0.6 | 2.8 | 5.0 | 5.3 |
| 200,000 × `new Array(600)`, one element | 71.0 | 27.8 | 147 | 118 |
| 20,000 × `new Array(4096)`, two elements | 2.1 | 3.2 | 3.7 | 4.9 |
| 200 × `new Array(4096)`, filled | 731 | 7.8 | 828 | 46 |

The last program needs 7.5 ms of thread CPU time on WasmGC and 8.5 ms on linear memory.

The arrays the runtime makes itself (`split`, key lists, RegExp results, `JSON.parse`) are appended to directly: `string/split`
takes 0.68 of the time on WasmGC and 0.76 on linear memory, `mixed/csv-parse` 0.77 and 0.80. The other array and
mixed benchmarks lie between 0.96 and 1.04 of the state before the review.

**Not reached yet:** at most five times as long as V8. `matrix-multiply`, `sieve`, `push-pop`, `map-filter` and `sort-i32` are there
or close; `find`, `indexOf`, `forEach`, `reduce`, `reverse` and `slice` take 5 to 32 times as long, because each element is
still a value of its own and each callback a call. Number vectors (#8537) take both away.
