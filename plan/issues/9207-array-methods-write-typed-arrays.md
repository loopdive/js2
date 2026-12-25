---
id: 9207
title: "Prepared path: Array.prototype.fill, push, unshift and splice convert what they write to a TypedArray"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2022
goal: ir-full-coverage
sprint: current
related: [8098, 8581, 8653]
---

# #9207 — Array's own methods on a TypedArray

## Problem

`Array.prototype.fill.call(typedArray, value)` stopped the program ("typed-array-element-write-of-an-unconverted-value")
where `value` was no Number (or no BigInt for a BigInt array). `test/built-ins/Array/prototype/fill/typed-array-resize.js`
fails for that reason (CI run of main 3c14229844, 2026-12-25). `push`, `unshift` and `splice` write through the same step.

## Implementation Plan

- `typedArrayElementWrite` (`src/ir/program/dynamic-typed-array.ts`) is the [[Set]] of a TypedArray element with the
  conversion; an assignment `o[i] = v` uses it as `memberAccess.typedArrayWrite`. The methods ask the same.
- `dynamic-array-like.ts`: `setGivenOrThrow` for a value the program gives, beside `setOrThrow` for one that is an element
  of the object already; both share the throw where the [[Set]] answers false.
- `convertingSet` (`dynamic-index-operations.ts`) is the one choice between the two writes; `putValue` and `ordinarySet` had
  a copy each.
- `fill` and `setArguments` (push, unshift, splice) use it.

Acceptance criteria: the test262 file passes and none is lost; no second conversion of elements; a program without typed
arrays keeps its bytes.

## Result

Measured on 2026-12-25 on main 41d010ca3 (IR path, standalone, `scripts/ir-census/prepared-census.mts` with the real
harness) over the files of `Array/prototype/fill`, `push` and `unshift`: all pass but `push/throws-with-string-receiver.js`,
which failed in CI before too. `fill/typed-array-resize.js` passes now. The 805 programs of
`scripts/prepared-byte-identity.mts` are byte-identical to main. 20,000 calls of `a.fill(object)` on arrays of 1,000
elements in a program that holds a typed array: median of ten runs 174 ms, 181 ms on main; the program is 80 bytes larger.
`tests/issue-9207-array-methods-write-typed-arrays.test.ts` compares with node.
