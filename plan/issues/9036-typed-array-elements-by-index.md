---
id: 9036
title: "Prepared path: a realm TypedArray's element is reached by its index, not by the index's text"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7978, 8536, 8552, 8954, 9030]
---

# #9036: TypedArray elements by index

## Problem

With #9030, about half of the time of Octane's mandreel is the access to elements of TypedArrays that stay objects of the
realm: views of one buffer in variables that unknown code can reach. `js.object.get-index` and its siblings (#8552) answer
a dense array themselves, but for a TypedArray they made the key of the index, looked the key up as a general one
(`typed-array-key`, which reads the index back) and only then read the element.

## Implementation Plan

- `realm-typed-array-access.ts`: `withTypedArrayAccess` puts the same arms before an entry that takes an index. There the
  receiver's brand is the whole question, because an integer index names an element of every TypedArray.
- `native-realm-buffers.ts`: the four entries (get, set, has, delete) join `TYPED_ARRAY_ACCESS`. `create-index` stays: the realm
  does not model a definition of an element.
- `index-operation-bodies.ts`: the dense array's arm stays first (`ordinaryHits`).
- `isValidIndex` compares once, as unsigned integers, instead of twice as f64, and the element count is a shift instead of a
  division.

Reused: the arms of #7978 and the order of #8782. No new body. The sites come from #8954, on which this builds.

Acceptance: node's answers for every kind of TypedArray, place and value on both backends, with resizable and BigInt arrays;
the element is read before the index's text is made; mandreel faster.

## Result

Node 22.24, WasmGC, standalone, 2026-12-24:

| Program | Before | After |
| --- | --- | --- |
| mandreel, second and third run | 5.1 to 5.5 s | 2.85 to 2.89 s |
| 3.5 million reads and writes of three views of one buffer | 142 ms | 66 ms |

## Review

An agent with fresh context compared reads, writes, `in` and `delete` at 26 keys, BigInt and resizable arrays, subclasses,
array methods on typed arrays and proxies with node on both backends, and found no wrong result. Fixed after it: the two
arms share one body, two file headers were out of date, and the index test says that it takes no NaN.
