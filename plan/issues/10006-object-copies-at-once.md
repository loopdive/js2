---
id: 10006
title: "The other copies of an object go property by property"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: object spread, object rest, Object.assign, Object.entries
goal: performance
related: [9968, 10000]
---

# #10006 — A spread behind other properties, rest elements, `Object.assign` and `Object.entries`

## Problem

#10000 copies a plain object at once onto a new object without properties. The other copies still list the keys, then search
each key twice and insert it. In `node_modules/.pnpm` of this repository (2026-12-27, a text search, copies of a package
counted again) there are 756 spreads behind other properties, 128 rest elements of a declaration, 1,463 `Object.assign(`, 531
of them with `{}` as the target, and 1,212 `Object.entries(`.

## Implementation Plan

- `own-data-in-order.ts`, new: the enumerable data properties of a plain object, each at the number it was created by. In this
  order they are defined on another object. Reading them runs no code. Deleted properties leave gaps, so an object that lost
  some counts as well, unless it lost far more than it holds.
- `js.object.try-copy-own` (`plain-own-copy.ts`) uses it where the target has properties, where the source lost one, and for a
  rest element, whose keys come in an argument vector (`vectorOf`). Each of these keys is searched once, not compared with each
  property. A copy onto an object without properties stays as it is.
- `js.object.try-assign-own` (`plain-own-assign.ts`), new: `Object.assign` stores by [[Set]], which can meet a setter or a
  read-only property. It goes on only while the target holds a writable data property or no object of the chain holds the key,
  and all of them are plain. Otherwise it answers false. Nothing ran until then, so the specified steps can begin at the first
  property and store the same values again. That needs the specified order, so a source with an index key or a Symbol takes the
  specified steps from the start.
- `js.object.try-own-entries`: `buildPlainOwnValues` makes the list of values or of pairs.
- `dynamic-copy-properties.ts`: the filter for the keys of a rest element is made by its only user, not by the walk all
  copies share. One helper, `unlessDoneByRealm`, asks the realm first for both.
- The bodies are neutral, so WasmGC and linear memory get the same change.

Acceptance: the same answers as Node on both backends for getters, setters, proxies, read-only properties, index keys, Symbols,
deleted properties, records; no second copy of a scan or test; programs keep their records.

Tried and left out: the insertion of a property that a search did not find, without the general definition. It was no
faster (0.56 against 0.57 µs).

## Test Results

µs per call, objects of four properties, best of 15 runs of 100 calls, Node 22, one container, 2026-12-27:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `{ ...s, ...e }` | 0.06 | 1.58 | 0.55 | 1.20 | 0.52 |
| `{ z: k, ...s }` | 0.07 | 1.38 | 0.51 | 1.21 | 0.45 |
| `const { a, ...rest } = s` | 0.07 | 1.24 | 0.41 | 0.93 | 0.39 |
| `Object.assign({}, s, { b: k })` | 0.12 | 1.75 | 0.87 | 1.64 | 0.77 |
| `for (const [k, v] of Object.entries(e))` | 0.56 | 1.94 | 1.66 | 2.13 | 1.32 |

`tests/issue-10006-object-copies.test.ts`: 49 programs on both backends answer as Node does, and a program of compact records
and one of wide records.

## Review

A review with fresh context compared 57 written and 1,500 random programs with Node on both backends. It found one wrong
answer: `Object.assign` stored in the order of creation, so where a later index key met a setter or a read-only property, names
created before it were on the target already. Only names are stored at once now. It also found that `Object.assign(instance, {})`
made an ordinary object of a compact record, 2 times slower afterwards; an empty source leaves the target alone now. After both
repairs the random programs answer as before this change (13 of 1,500 differ from Node, the same ones). Duplicates it named are
folded: the test for a data property, the test for a name, the list of scan locals and the definition on the target.

`Object.entries` of an object with a late index key makes its pairs in vain, about 10 % slower than before.
