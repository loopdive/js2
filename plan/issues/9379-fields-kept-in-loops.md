---
id: 9379
title: "Linear memory: loops over arrays read the address of the elements again in every pass"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: high
task_type: performance
area: backend
language_feature: arrays
es_edition: multi
goal: performance
parent: 8529
related: [8531, 9120, 9357]
depends_on: []
assignee: "ttraenkler/native-mode"
origin: "Project lead, 2026-12-25: catch up where native programs are slower, use wide SIMD and automatic vectorization."
---

# #9379 — Fields that a loop does not change

## Problem

A typed array and a list of numbers are a record with the length and a reference to the elements. On linear memory

```js
for (let i = 0; i < a.length; i++) a[i] = a[i] * 0.99 + 1;
```

loads the length and the address of the elements in every pass, because the record and the elements lie in one memory: to
an engine, and to LLVM behind `--native` (#9357), the write to an element may have changed them. So neither moves the
loads out of the loop, and LLVM makes no vector code ("cannot identify array bounds").

## Implementation Plan

The linear backend still knows the types, so it knows that a write to an `f64` element changes no field.

- **`src/backend/linear/loop-fields.ts`** (new) says which `local.get x; record.get field` of a loop are the same in every
  pass: the loop does not assign `x`, and neither it nor a function it may call writes the field, seen as the type itself,
  a supertype or a subtype. A call of a function value may reach every function.
- **`function-lowering.ts`** reads them into variables in front of the outermost loop for which that holds.
  `object-lowering.ts` takes the variable in place of the load and still traps for null where the loop reads it. The read
  in front may see null, which is address zero and memory too.
- **`src/backend/linear/call-graph.ts`** (new) takes over the walk over the callers from `allocating-code.ts`, so that both
  questions about what a call may do use one. A function that calls a function value may lead to every function, however
  far down the calls it stands (a review found that the first version only looked at the loop itself).
- WasmGC needs none of this: there a write to an element is known not to change a field.

Acceptance: hand-written programs in which something changes the field answer the same on both backends; no load is left in
a loop that keeps the field; the output of WasmGC does not change.

## Result

Linux x86-64, one loop over 4096 elements, 5,000 times, in ms:

| pass | native before | native now | now, for the machine's own processor | V8, the JavaScript |
|---|---|---|---|---|
| `f[i] = f[i] * 0.99 + 1`, `Float64Array` | 13.0 | 4.6 | 1.5 | 13.6 |
| `out[i] = (px[i] * 3 + 128) >> 2`, `Uint8Array` | 15.4 | 2.1 | 0.7 | 26.8 |
| `w[i] = (w[i] ^ (w[i] << 13)) >>> 1`, `Uint32Array` | 9.9 | 1.5 | 1.3 | 17.9 |
| `s += f[i]`: additions keep their order | 10.6 | 11.3 | 10.7 | 20.8 |

The same modules in V8 gain at most a tenth on most of these loops. 13 larger programs keep their time and grow by at
most 18 bytes.

`tests/issue-9379-fields-kept-in-loops.test.ts` has eleven ways to change a field in a loop, four in which it stays, and a
null reference that only a later pass reads.

Not done: lists of numbers (`number[]`) whose index is not proven to exist still go through a call in every pass (#9238).
