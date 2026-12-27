---
id: 9999
title: "A module has no built-in parts that only its text suggests"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7172, 8361, 9007, 9782, 9902, 9943]
loc-budget-allow:
  - src/ir/objects/source-plain-objects.ts
  - src/ir/dynamic/source-dynamic-contracts.ts
  - src/ir/prepared-program/program-source.ts
func-budget-allow:
  - src/ir/dynamic/source-dynamic-contracts.ts::programDynamicContracts
---

# #9999 — Parts of the realm that nothing needs

## Problem

`programObjects` (`src/ir/objects/source-plain-objects.ts`) decides from the text of a program which built-ins its module
holds. A name in a function that never runs counts, and so does a method's name on any value.

## Measured before (2026-12-27, branch of #9943, `-O3`)

semver's bundle has 993 KB. Without optimization its 1,176 KB hold:

| Part | KB | Why it is there |
| --- | --- | --- |
| Printing of objects for `console` | 105 | a debug function behind `typeof process === "object" && …`, which nothing runs |
| Proxies | 170 at `-O3` | esbuild's `__toESM` copies the prototype of a module's exports, which could be a function (#9007) |
| Methods of iterators | 17 | `map`, `filter` and `join`, which it calls on arrays, beside one `map.keys()` |

## Implementation Plan

- `object-flow/realm-needs.ts` (new): what the analysis of the whole program (#9782) knows about that, in one description
  that replaces `ProgramObjectFacts.neverRuns`:
  - `neverRuns`: as before (#9943). `programObjects` now skips the body of such a function too, but not its computed name.
  - `mayBeIterator`: whether the value of an expression may inherit from `Iterator.prototype`. Asked where the checker
    alone answered before (#8361).
  - `mayInheritFromFunction`: whether an object that is no function may have one as its prototype. Asked only for a
    prototype that the program copies from another value. A function that the source itself gives counts as before.
- `object-flow/evaluation.ts`: in a compiled program too, a condition decides what runs, but only where a name that nothing
  declares decides it (`typeof process`) or a property that nothing stores (`options.debug`). The analysis can fail to say
  that a value may also be undefined, so nothing else decides.
- Without the analysis (a small program, a library, a program that takes too long) all answers stay as they were.

Simplified on the way: the bundler's helpers of the tests are one constant (`tests/helpers/bundler-helpers.ts`).

Size grants: the growth (2026-12-27) is one option that each of these hands on, and in `source-plain-objects.ts` the four places that
ask it. The answers are in a module of their own.

## Result (2026-12-27, `-O3`, KB)

| Bundle | Before | After |
| --- | --- | --- |
| semver | 1,013 | 441 |
| minimatch | 922 | 874 |
| marked | 888 | 880 |
| js-yaml | 489 | 488 |
| eventemitter3 | 210 | 210 |
| Acorn | 1,069 | 1,069 |

Both on main of 2026-12-27 07:00Z with #9943. Five of them (all but Acorn) also run 6 to 57 more calls each, whose hash is
the one that Node gives. Left out is minimatch's `[[:alpha:]]`, which stops the program on main too.

eventemitter3 keeps the proxies: its module exports a function, whose prototype `__toESM` really copies.

## What the review and the checks corrected

- `Iterator.from` and the statics of a subclass, `it[Symbol.asyncIterator] ? a : b`, `typeof` of a function that a block
  declares, `Object.create` out of an object that other code has or under a computed key, and `[1].take(1)` where the
  prototype of arrays inherits from `Iterator.prototype`.
- Older, and hidden so far by unused code: the rest of a pattern (`[...[a]]`) makes an array, but only a rest parameter
  counted as one. A program without any other array ended there.

Not done: the tables of Unicode's properties (18 KB in each program that builds a pattern at run time). A name of a group
may need them without the flag `u`.

Acceptance:

1. `tests/issue-9999-parts-of-the-realm.test.ts`: each part is gone where the analysis rules it out and there where it is
   needed. Both backends.
2. Over test262, in Node: no function runs that counts as dead, no iterator is where `mayBeIterator` denies one, and
   `Object.create` gets no function where `mayInheritFromFunction` is false.
3. Quality: the facts stand in one module and pass through as one value.
