---
id: 10022
title: "A function that a built-in only calls keeps no source text"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9902, 9943, 9999]
---

# #10022 — Callbacks and classes that no code prints

## Problem

#9902 keeps the source text of a function only where a function object of it can become text. Two rules were too wide:

- What a built-in gets counts as text, also a callback that it only calls: the second argument of `replace` and
  `replaceAll`, and those of `then`, `catch` and `finally`.
- An instance and its class have the same origin in the analysis, so `${version}` kept the source of `class SemVer`.

## Implementation Plan

- `object-flow/conversions.ts`: `convertedBy` leaves out a function at a position where the built-in only calls it. Any
  other value there still counts, and so does a function in the place of the pattern, which `replace` turns into text.
  `textsOfFunctions` asks for the function object itself, not for what it made.
- `object-flow/built-ins/strings.ts`: what the callback of `replace` gives becomes text.
- `callAdded` (`built-ins/calls.ts`): a method of the file that a built-in finds, through a getter too, gets what the
  built-in passes. `replace` asks for `Symbol.replace` and `exec`, `catch` and `finally` for `then`. So the callback counts
  as text only where such a method makes it text, and one shared function replaces the lookup in `strings.ts`.
- Quality: no new kind of fact, no new module, one list of the promise methods for both questions.

## Result (2026-12-27, `-O3`, on #9999)

| Bundle | Source texts kept | Module before | Module after |
| --- | --- | --- | --- |
| semver | 16.3 -> 0 KB | 441 KB | 401 KB |

Acceptance:

1. `tests/issue-9902-function-texts.test.ts`: four more ways that leave the text out and eleven more that need it. Both
   backends.
2. Over test262, in Node: `Function.prototype.toString` never gets a function whose text the analysis drops. The same for
   225 programs that a review wrote against the change; 17 of them failed with the first version.

`Object.defineProperties` leaves out the text of a function that gets the properties. Any other object that gets them
must stay a converted one: without that Acorn's parser had another object layout, without the fast copies of its
methods, and took 33 instead of 15 ms per parse. The speed check of the merge queue (#9322) found it on 2026-12-27.
