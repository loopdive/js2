---
id: 8536
title: "Dense arrays: elements in a sequence, reached by their integer index"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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

While `elements` is there, the array is **dense**: its own index properties are exactly 0 to `size - 1`, each an ordinary data
property (writable, enumerable, configurable) that lies in the sequence and not in the table. The array is extensible, and its
`length` is writable, a small integer and at least `size`. So `new Array(8)` is dense with no element, and a push after it
is not. `length` stays an entry of the table and is written with every change, as a small integer without allocation.

**Whatever does not fit makes it an ordinary array for good.** One function, `expose`, moves the elements into the table. It is
called by

- the search for an own entry (`findOwn`), when it found nothing, the object is an array and the key is the index of an
  element. So code that knows only the table never misses an element. A hit and every other object pay nothing;
- whatever changes more than a value: defining with other attributes, `preventExtensions`, `seal`, `freeze`, a hole.

### Operations

They take the index as a number (#8552) and answer for a dense array before the key is formed:

| Operation | Element, `i < size` | `i = size` | Otherwise |
|---|---|---|---|
| read | from the sequence | Get | Get with the text of the index |
| has | true | HasProperty | HasProperty |
| write | into the sequence | append, if no prototype holds an index | Set |
| create (results of `map`, `filter`, `slice`, literals) | into the sequence | append | ArrayDefineOwnProperty |
| delete | the last one goes, any other: ordinary array | nothing to do | nothing to do |

`push`, `pop` and `length = n` work on the sequence too. "No prototype holds an index" is asked anew each time. The answer is
kept as long as neither `Array.prototype` nor `Object.prototype` got a new key.

### Modules

| Module | Change |
|---|---|
| `runtime/wasmgc/values/dense-array-bodies.ts` (new) | the invariant, `expose`, append and the search, in neutral operations: one runtime for both backends |
| `backend/wasmgc/resources/native-dense-arrays.ts` (new) | the type and the functions as resources of the realm |
| `index-operation-bodies.ts` | the table above |
| `array-tail-read-body.ts` | `push`, `pop` and the reads at the end use the sequence; their own search for the last entry goes |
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
