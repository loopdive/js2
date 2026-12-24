---
id: 8481
title: "Prepared IR path: weak collections that do not keep their keys alive"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: hard
task_type: implementation
area: ir
language_feature: weak-collections
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8385, 8482]
related: [7933, 8458]
---

# #8481 — WeakMap and WeakSet entries on the key

## Problem

A weak collection on the Prepared path holds its keys and values strongly (#7933, "Design decisions"), so nothing it
ever held is freed while it lives. No program can observe that without a collector's callback, but its memory grows.
The times of the linear lookup are in #8482, whose index serves the weak collections too.

## Why the entry must not always be on the key

Without ephemerons the entry is held by the collection or by the key, and each choice leaks in one common program:

```js
const data = new WeakMap();                     // one collection, many short-lived keys
function visit(o, seen = new WeakSet()) { … }   // many short-lived collections, the same long-lived keys
```

Held by the collection (today), the first keeps every key it ever saw. Held by the key, the second leaves an entry on
every object for each call, and a lookup that walks them gets slower with each call. The second pattern works today and
must not get worse.

## Implementation Plan (agreed 2026-12-23, to be built later)

1. **A collection that lives as long as the program puts its entries on the keys; any other keeps them itself.** For the
   first kind the key's lifetime is exactly what an ephemeron gives, so nothing is held too long. It is a
   `new WeakMap` / `new WeakSet` in code that runs once: top-level code of a script or of a module that is evaluated
   once, outside a loop and a function. A class's static block or field does not count. The number of such places in
   the source bounds the entries of one key.
   It must be the whole initializer of a top-level `const`. A `let` or `var` can get a new collection
   (`data = new WeakMap()`, a common way to clear one), which would leave the old one's entries on the keys.
2. **The key's entries are a collection too.** The key holds a realm collection, keyed by the weak collection
   (`o -> (m -> value)` instead of `m -> (o -> value)`): the same storage, the same find, the scan up to eight entries
   and #8482's index above. No second list and no second lookup.
3. **One step in the IR**: a weak collection's operation first asks which collection holds the entry and under which key
   (`(m, o)` or `(entries of o, m)`). `lookup` in `dynamic-collections.ts` does that for `has`, `get`, `delete`, `set`,
   `add` and `getOrInsert`; the algorithms stay as they are. A key without entries answers `m` itself, whose own storage
   is empty then, so a miss allocates nothing.
4. **Where the key keeps them**: a third optional field (`OPTIONAL_OBJECT_FIELD`), only in programs with a collection of
   the first kind, found by `holderOfObject` like the other two. A Symbol has no such field: its entry stays in the
   weak collection.
   **Cost**: one reference in every ordinary object of such a program, 8 bytes in Node and 4 in an engine with
   compressed pointers (derived from the layout, not measured), as for each of the other two fields. To measure with the
   implementation: a million small objects, time and heap, beside the first field's 24 ms against 22 (#8482).

Not solved, by name: a weak collection that is not such a `const` holds its keys as today, and an ephemeron cycle
through a value (`m.set(k, { k })`) is freed only for the first kind.

## Acceptance

Times no worse than with #8482's index, the weak rows of `tests/issue-7933-*.test.ts` unchanged, and a program that adds
and drops keys in a loop keeps a bounded heap: with a collection of top-level code, and with a new `WeakSet` per call over
the same objects. Programs without a weak collection in top-level code keep their bytes. Code quality: no second storage,
no branch per method.
