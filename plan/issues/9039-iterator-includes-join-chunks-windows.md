---
id: 9039
title: "Iterator.prototype.includes, join, chunks and windows on the Prepared path"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
related: [8121, 8358, 8361, 8371]
---

# `Iterator.prototype.includes`, `join`, `chunks`, `windows`

The realm lacks the methods of three proposals. test262 has 140 files for them, of which 125 fail on the IR path (the
daily run on main `cbb0964c`, 2026-12-24): a call of a missing method is a `TypeError`.

```js
function* g() { yield 1; yield 2; yield 3; }
g().includes(2);                          // true
g().join("-");                            // "1-2-3"
[...g().chunks(2)];                       // [[1, 2], [3]]
[...g().windows(2)];                      // [[1, 2], [2, 3]]
[...g().windows(4, "allow-partial")];     // [[1, 2, 3]]
```

## Implementation Plan

Rows next to their siblings, over the mechanisms of the existing helpers:

- `src/shared/contracts/iterator-members.ts`: the names; the catalog, the rungs and the object kinds follow from them.
- `dynamic-iterator-helpers.ts`: `includes` and `join`, which consume their iterator. `includes` shares the search loop
  of `every`, `find` and `some` (`firstMatch`), and `sameValueZero` with Array's `includes`; `join` shares the separator
  and the element step with Array's `join`.
- New `dynamic-iterator-buffers.ts`: `chunks` and `windows`, helper objects over one buffer. They differ in how a full
  buffer makes room and in whether a short rest is yielded.
- New `dynamic-iterator-counts.ts`: the checks of counts, of which `take` and `drop` use one.
- `dynamic-iterator-helper-calls.ts`: `afterChecks`, the one place where a failed check closes the iterator. The callback
  helpers, `take` and `drop` each had a copy.
- A helper object can yield a last value (`settleLast`), after which it is completed: the iterator below is done, so its
  `return` must not be called any more.

Acceptance: the 140 files pass; other programs keep their bytes; no second copy of a check, a loop or a join.

## Result

- 140 of 140 files pass, 125 of them newly, and none of 90 other files of `built-ins/Iterator` is lost.
- `scripts/prepared-byte-identity.mts`: all 805 programs keep their bytes. Programs that `join` or search an array beside
  a generator do not grow.
- Tests: `tests/issue-9039-iterator-includes-join-chunks-windows.test.ts`. Node has none of the methods, so node runs the
  programs with the proposals' steps written in JavaScript.

`Iterator.zip` and `Iterator.zipKeyed` are not part of this.
