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
- `scripts/prepared-byte-identity.mts`: all 805 programs keep their bytes. None of them holds an iterator, so this shows
  only that programs without one are untouched; the other helpers are covered by the 90 files and by
  `tests/issue-8371*` and `issue-8358*`.
- Size, unoptimized, 2026-12-24: a program with a generator grows by 0.3 %, by 0.9 % if it also calls `join` on an array
  and by 1.5 % with `includes`; by 6.9 % where the receiver of both is unknown and may be an iterator.
- Tests: `tests/issue-9039-iterator-includes-join-chunks-windows.test.ts`. Node has none of the methods, so node runs the
  programs with the proposals' steps written in JavaScript.

`Iterator.zip` and `Iterator.zipKeyed` are not part of this.

## Review

A review with fresh context (2026-12-24) ran 22 programs with several hundred checks and found no wrong result. It found
that a generator beside an array `join` and `includes` grew by 5.3 %: the two are now held like the lazy helpers, only
where the source may read them off an iterator. Shared since: the conversion of an argument that closes the iterator, the
pieces of `join` and SameValueZero, each in a module of its own.
