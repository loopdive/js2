---
id: 10154
title: "A key such as `name + 5` ends in a digit"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8869, 8944, 9943, 10134]
---

# #10154 — A key such as `name + 5` ends in a digit

## Problem

```js
places[places[1] + 5] = pair;
```

Where the analysis can't rule out that `places[1]` is a text, the object flow took the key for any text at all. The store
could then replace a `prototype`, or a property that the language reads by itself, so what it stored counted as known to
code outside the file. Octane's EarleyBoyer stores its pairs that way, which is one of the reasons why they have no layout.

## Implementation Plan

- A new `Key` in `objects.ts`, `NUMBERED`, for names that end in a digit. `Evaluation.#keys` gives it for `x + i` where `i`
  is an int32 (`isOnlyInt32`) and the sum can be a text.
- An object keeps such values with those under an index. `#elementKey` says which names they can have. So there is no new
  cell, and `entries` and `spelledKeys` hand on the key.
- `canMeet` says whether two keys can mean one property. It takes the place of the comparisons in `Outside.sharedUnder` and
  of the tests for an index in `offers` and `read`.
- `Outside.mayRead`: the language reads an element of `Array.prototype` by itself, for the hole of an array. One of a
  function it reads only once it gets the function, as `join.call(f)` does: `Conversions` finds it there.
- `i` can be undefined where the analysis does not say so, so the key also meets names that end in `undefined`.
- Clean-up on the way: `gatherShared` listed the elements twice.

## Result (2026-12-27, on the branch of #10134)

An object that code stores under such a key of a function keeps its layout.

Acceptance:

1. `tests/issue-10154-keys-that-end-in-a-digit.test.ts`: three programs whose objects keep their layouts and that answer as
   Node does, a class with a method of such a name, and 38 whose calls Node confirms.
2. The speed guard's programs keep their speed.
