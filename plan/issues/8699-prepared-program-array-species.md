---
id: 8699
title: "Prepared path: an array method aborts when the program gives Array its own Symbol.species"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-linear-neutral
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: arrays
goal: ir-full-coverage
sprint: current
parent: 8108
related: [8441, 8070, 8100]
---

# #8699 — `Array[Symbol.species]` of the program

## Problem

```js
Object.defineProperty(Array, Symbol.species, { get: function () { return undefined; } });
[1, 2, 3].slice(1); // [2, 3]; on the Prepared path the run-time abort
```

On main 4d55a254a3 (`standalone`) every method that makes its result by ArraySpeciesCreate (concat, filter, map, slice)
ends in `a redefined @@species of a realm constructor` unless the species is still `Array`. #8108 left it as "precise, not
wrong; a precise answer is a later slice". `linear` has no realm on this path and refuses the program.

## Cause

`arraySpeciesCreate` (`src/ir/program/dynamic-array-species.ts`) has two ways to read a species: for %Array% a guard that aborts
(#8108), for every other constructor the steps of the specification (#8441, which came later). The second also covers %Array%.

## Implementation Plan

- `fromSpecies` uses the general steps for every constructor in a program that holds Symbols. In a program without Symbols
  %Array% keeps its shortcut: nothing can have changed its species.
- `requireOwnSpecies` (`dynamic-symbol.ts`) has no caller left and goes.
- The row of `tests/issue-8108-…` that pinned the abort is replaced by agreement with node.

### Acceptance

- A species of `undefined`, `null`, `Array`, a constructor, a value that is no constructor, and a getter that throws agree with
  node, over slice, concat, map and filter.
- Still a named abort: a species that is another built-in constructor or a constructor that makes a Proxy (#8441's limits).
- A program without Symbols keeps its bytes.
- Quality: one way to read a species, less code than before.

## Result

Measured 2026-12-23 on this branch against main 4d55a254a3.

- Agreement with node, each value with one or two of the methods: `undefined` (slice, concat), `null` (map), `Array` (filter), a
  data property (slice), a constructor with the length it is given (slice, map), a number (slice), a plain object (concat) and a
  getter that throws (slice).
- A program with Symbols, slice, map, filter and concat went from 100,352 to 100,117 bytes; the one with an own species from
  134,868 (abort) to 134,751 (right answer). `scripts/prepared-byte-identity.mts`, 805 programs: this change alters none.
- With the old shortcut in every program two of the three tests fail.

Left open, the same before this change:

- A species that is another built-in constructor (`Map`, `Object`): the named abort `ArraySpeciesCreate with a built-in
  constructor`. One that answers a Proxy: `ArraySpeciesCreate constructing a Proxy`.
- `splice` and `flat` do not exist on this path yet, with or without a species.
