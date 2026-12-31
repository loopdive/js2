---
id: 9700
title: "A program that replaces next of the language's iterators gets NaN where Node gives its own values"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
language_feature: iterators
related: [8869, 9598, 9844]
---

# #9700 — Replaced steps of the language's iterators

## Problem

```js
Object.getPrototypeOf([].values()).next = () => ({ done: false, value: "own" });
function first(list) { for (const x of list) return x; }
function add(a) { return a + 1; }
add(first([1, 2])); // "own1" in Node, NaN in js2 on both targets (main c3ff185da4, 2026-12-31)
```

The object flow (`src/ir/analysis/object-flow`) takes the elements of the array for what the loop gives, so `a` counts as a
number. It gives each iterator a `next` of its own, which hides the one that the program puts into the prototype. The
iteration itself runs the right step; only the type is wrong. The same goes for Maps, Sets, strings, generators, spreads
and patterns.

The same happens where the program's `next` is a getter, a function that the file does not create or one of the language,
where the iterator was made before the replacement, and where `Array.prototype[Symbol.iterator]` becomes another method
of the language, such as `entries`.

## Implementation Plan

- `BuiltIns.iterator`: a step of the language also runs what the program has put into the prototype by the time of the call.
- `ProgramFlow.#hasStepOfFile` asks the prototype of the language's iterators too and counts everything that is not the
  step the iterator was made with, so `iterate` follows the steps for an array and, with `#characters`, for a string.
- `hasOwnIterator` counts functions of the language that the program stores there.
- Removed: the second check of the iterators' prototype in `givesElements`, which now asks `#hasStepOfFile` like `iterate`.
- Quality: no new way to iterate; the path for iterators of the program is taken in more cases.

## Acceptance criteria

- `tests/issue-9700-replaced-iterator-steps.test.ts`: types and results as in Node on both targets.
- Programs that leave the iterators alone compile to the same bytes.

## Result (2026-12-31, base c3ff185da4)

805 test programs, Acorn on both targets and six Octane programs compile to the same bytes as before.
