---
id: 9058
title: "Prepared path: a typed array element is read and written as a plain number at the site"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
depends_on: [9030, 9036]
related: [8954, 9048, 9066]
---

# #9058: typed array elements at the site

## Problem

With #9036 an access by a Number finds the element of a TypedArray without the text of the index, but the operation takes and
gives values of unknown type: each read boxes the element and each write unboxes it. One access costs 17 to 20 ns, and Octane's
mandreel does little else.

## Implementation Plan

- Two realm functions next to the other element operations (`realm-typed-array-bodies.ts`):
  `js.object.typed-array-read-number(object, index) -> f64`, NaN where there is no such element, and
  `js.object.typed-array-write-number(object, index, f64) -> i32`, whether it wrote.
- `src/ir/program/dynamic-typed-element-sites.ts` calls them in front of the general access, only in a program that holds
  TypedArrays and only where receiver, key and value can be of the kinds. An element that is NaN takes the general way.
- The key and the value are used again in the general access behind it, where they are hardly ever numbers: `tested-numbers.ts`
  counts these uses like those behind a failed number test, so they need no box in front (#9066).

- Reused: the element access and layouts of `js.object.typed-array-get` and `-set` (`readElement`, `writeElement`), the key's
  number of `whereIndex` (`numberOrNaN`). Removed: the second copy of "unbox where it is a Number" (`whereNumber`) and of the
  question whether a TypedArray holds BigInts (`holdsBigInts`).

Acceptance: every kind of TypedArray, key, value and receiver answers what node answers; mandreel is faster; one module holds
the arm at the site, and it writes no element access of its own.

## Result

Time per access in ns, 2026-12-25, Node 22, 1,000 elements, each case in its own process, the least of 180 runs, against
a40917c7cb:

| Access | before | after |
| --- | ---: | ---: |
| Float64Array read | 18.7 | 11.9 |
| Float64Array write | 20.3 | 12.0 |
| Float64Array read and write back | 40.3 | 35.1 |
| ordinary array read | 7.2 | 8.8 to 9.9 |
| ordinary array write | 13.0 | 14.2 |
| ordinary array read and write back | 19.7 | 25.9 to 26.8 |

- Ordinary arrays lose only in a program that also holds TypedArrays. Without the question for an ordinary array in front (short
  enough for the engine to inline it) they lost 1 to 2 ns more.
- mandreel, an earlier state of this change on 2026-12-24: 3.2 to 3.6 s before, 1.9 to 2.3 s after, together with #9048 and #9066.
- A module with TypedArrays grows by about 85 bytes per access by a computed key.

## Review

A review with fresh context found that a Proxy stored by a computed key ended the program: the test of the value did not let
proxies through, the one of the key did. Fixed with one shared `whereNumber`, and tested. It also asked for the shared
`holdsBigInts`, for names like the siblings', for one guard with its reason in `typedElementOr` and for clearer comments in
`tested-numbers.ts`; all done. Older and unchanged: a Proxy as the key ends the program.
