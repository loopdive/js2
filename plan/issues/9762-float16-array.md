---
id: 9762
title: "Float16Array, @@species of any constructor, and $262 in a second realm"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: test262-conformance
related: [7978, 8419, 8653, 9306, 9730]
---

# #9762: Float16Array, @@species of any constructor, and `$262` in a second realm

## Problem

Of the 21 files of `staging/` around typed arrays and buffers that still fail once #9730 is in (census with the real
harness, 2026-12-26), 9 have one of three causes:

- `Float16Array` (ES2025) is no property of the global object, although a DataView reads and writes the type (#8419).
  `sort-negative-nan.js`, `toString.js`.
- `slice` and `map` stop where the `constructor` of the TypedArray has a @@species that is a built-in of another kind
  or a constructor of another realm. `slice.js`, `slice-species.js`, `slice-bitwise-same.js`, `map-and-filter.js`.
- `other.$262.detachArrayBuffer(buffer)`: a host defines `$262` in every realm, the runner's prelude only in the first.
  `set-wrapped.js`, `iterator-next-with-detached.js`, `constructor-buffer-sequence.js`.

## Implementation Plan

- `realm-buffer-family.ts`: `Float16` joins `TYPED_ARRAY_ELEMENTS`, behind the other Number types, so the selectors of
  those stay as they are. The constructor's rows, its element reads and writes and its literals come from that list.
  `UNHELD_TYPED_ARRAY_CONSTRUCTORS` goes, and so does `numberElementsBut`, whose second user was that exception.
- `realm-typed-array-search.ts`: a Float16 element is compared as a number, as the two other float types are: two zeros,
  many NaNs. One arm serves the three.
- The checker's library takes `lib.esnext.float16.d.ts`: without a declaration `new Float16Array(…)` is a class nobody
  knows. The lists of the provided globals name it.
- The value bridge and `console` name it too, so it crosses an export and prints as in Node. An engine without the type
  (Node 22) gets an array.
- `dynamic-typed-array-species.ts`: a program that holds Symbols reads @@species of every constructor, the built-in ones
  included; the branch that knows a built-in by its identity is for a program without Symbols only.
- `test262-fyi-runtime.js`: `createRealm()` stores the new realm's `$262` on the new global object.

**Quality criterion:** no list names `Float16Array` that could derive from `ELEMENT_SIZE`, and TypedArraySpeciesCreate
has one way per kind of program instead of two after another.

## Result

- 9 more files pass. 175 other files pass as before: every 14th of `built-ins/TypedArray*`, and every third of the
  others that name `Float16Array` or use the harness that tests every constructor.
- A program with a TypedArray grows by 2.4 KB (1.1 %): `new Uint8Array([1,2,3]).slice(1).join()` with the harness from
  207,177 to 209,628 bytes. One without a TypedArray does not change, but for the 70 bytes of the prelude's new line.
- Node 25 answers `-1` for `new Float16Array([1, -3]).lastIndexOf(-3)`. js2 finds the element.

Still open in this group: a second realm's `eval` of a text with a constructor's name (3 files), a Proxy as the species
of a buffer, the key list of `%TypedArray.prototype%`, `Object.freeze` of the global object, `from_realms.js`.

## Tests

`tests/issue-9762-float16-array.test.ts` (15 programs). Rows of the tests of #7932, #8004 and #8551 that expected a realm
without `Float16Array` now expect it; three rows of #8004 failed on main, which has `structuredClone` and `setTimeout`
now, and ask for `alert` and `document`.

## Review

A fresh agent compared about 60 programs with Node. It found the value bridge and the printed constructor, both fixed,
and the copied arm of the search, now one.
