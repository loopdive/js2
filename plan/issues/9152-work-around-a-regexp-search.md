---
id: 9152
title: "Less work around a RegExp search: split, match objects, positions that cannot match"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
language_feature: regexp
goal: standalone-mode
sprint: current
related: [8988, 8536, 8393]
---

# #9152: less work around a RegExp search

## Problem

With #8988 the search itself is a Wasm function. In a program that calls `exec`, `replace`, `split` and `test` on a text
of 15,000 characters, most of the time was around it:

- `split` started one sticky search at every position, as the specification's text does.
- A match object got `index`, `input` and `groups` one after the other through the general define, and its table grew
  twice on the way. A RegExp object got `lastIndex` the same way.
- A search that failed inside a run of letters (`[a-z]+\d`) began again at the run's next letter, so a word cost the square
  of its length.

## Implementation Plan

- `realm-string-split.ts`: a pattern without the `u` or `v` flag searches on from the cursor. The first match from there is
  what trying each position finds. A Unicode pattern keeps the steps, because its positions are code points.
- `known-property-table.ts` (new): the property table of a new object whose first keys the compiler knows, each entry at
  the place its text's hash gives. `newArray` (`dense-array-bodies.ts`) uses it for `length` and takes further first
  properties; the match object and the RegExp object use the same.
- `regexp-direct/program-flow.ts`:
  - `leadingLoop`: a pattern that begins with `x+` or `x*` and goes on with something no `x` can start. After a failed
    attempt the search goes on at the end of the run.
  - `searchWindow`: every match is at least n units long, and only certain units can be in it. Where the n-th unit from here
    is none of them, the search goes on n units later.
- Quality criterion: `firstUnits` and `searchWindow` share one walk over the pattern; the entry of a known key is built by
  the function that fresh records use; no second way to make an array.

Acceptance: node's answers for split, match objects and searches; random patterns find what the interpreter finds.

## Result

Node 22.24, WasmGC, standalone, 2026-12-24, microseconds per pass over a text of 15,000 characters, a shared machine:

| Stage | Before | After | Node |
| --- | ---: | ---: | ---: |
| `exec` in a loop, 300 matches | 209 | 100 | 44 |
| `replace` of 300 dates | 67 to 86 | 35 | 36 to 68 |
| `split` into 600 parts | 53 | 35 | 36 to 53 |
| `test` in a loop, 300 matches | 69 | 57 | 36 |

What is left of `exec` and `test` is mostly the way to the call: the lookups of `exec` and `lastIndex` by name.

A text full of a window's units costs more, because the window skips nothing there: that is why a window has at least four
units. A pattern that only later comes to its loop (`[A-Z]?[a-z]+\d`) still takes the square of a word's length.

## Review

An agent with fresh context ran 136,500 random searches against the interpreter and node, split with 29 patterns on ten
texts, and match objects under delete, freeze, redefinition and growth, and found no wrong result. Fixed after it: short
windows and the double test per unit slowed dense texts by up to half; the fields of an object with a filled table, the
wrapping of an entry and the analysis of the leading loop each existed twice; a comment gave a wrong bound.
