---
id: 9672
title: "Read the length of a value that may be a typed array from the array"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: performance
language_feature: typed-arrays
parent: 9569
---

# #9672 — The `length` of a typed array that comes from outside

## Problem

A function that takes a typed array from outside its module reads `a.length` through the property tables of the array and
its two prototypes and then calls the getter: 80 to 107 ns per read on both backends. The element behind it costs 10 ns.
So nearly the whole time of `for (let i = 0; i < a.length; i++) s += a[i]` is the `length`.

## Implementation Plan

- One realm function, `js.object.typed-array-read-length` (`src/runtime/wasmgc/values/typed-array-length-read.ts`),
  answers the length as a plain number, or NaN where the general read has to answer.
- It answers where the array has no property of its own and its two prototypes are as the realm made them. For that it
  uses the guard mark that %RegExp.prototype% and %String.prototype% have already (`NativeRealmIntrinsic.guarded`): every
  write to a guarded object clears it. One way did not, as nothing had relied on a missing property before: a [[Set]]
  that creates a property on another object than the one it looked at (`Reflect.set({}, "length", 1, prototype)`,
  `super.length = 1`). It does now.
- The site is the object arm of a constant read of `length`, in programs that hold typed arrays only
  (`dynamic-typed-element-sites.ts`, next to the element's read, with one shared helper for "a number or the rest").
- Removes duplicates: the test of the guard mark (`hasGuardMark`), so far written out in `realm-regexp-replace.ts`,
  `regexp-literal-replace-probe.ts` and `ascii-cursor-checks.ts`.

## Acceptance criteria

- Same answers as node for own properties, changed, deleted and replaced getters, changed prototype links, subclasses,
  detached buffers and buffers that change their size (`tests/issue-9672-typed-array-length.test.ts`).
- Arrays, strings and plain objects with a `length` do not get slower by more than a call that fails its first test.
- Code quality: one concern in one module, no second copy of the guard test.

## Result

Microseconds for 1,000 bytes of a `Uint8Array` that comes from outside (2026-12-26, WasmGC; linear memory is alike):

| loop | before | after | V8 |
| --- | --- | --- | --- |
| sum | 96 | 22.5 | 0.8 |
| hash with `Math.imul` | 106 | 27.4 | 1.3 |
| fill | 102 | 22.6 | 1.0 |
| CRC-32 | 91 | 27.6 | 10.1 |
| 32 bits from four bytes | 29 | 12.7 | 0.6 |

Not slower: arrays (3.55 before and after), strings (3.23), writes to objects (75). A plain object with a property
`length` pays about 4 ns more for each read. The module grows by 240 bytes.

What is left is a test and a call per element. Versions of a function for typed arrays, tested once at the entry, come
next.
