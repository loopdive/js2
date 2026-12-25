---
id: 9248
title: "Prepared path: a RegExp subclass in replace, and ToPrimitive without Object.prototype"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2018
goal: ir-full-coverage
sprint: current
related: [7671, 7700, 8211, 8389, 8441]
---

# #9248 — Objects off the usual prototype chain

## Problem

Two run-time aborts stood where the realm can answer (census on main 07234d96c):

- `String.prototype.replace` with a RegExp whose prototype is not `RegExp.prototype`, in a program that does not name
  `Symbol.replace`: `RegExp/named-groups/groups-object-subclass{,-sans}.js` (ES2018).
- ToPrimitive of an object without a `toString`, in a program that calls `Object.create`:
  `Array/prototype/flat/symbol-object-create-null-depth-throws.js` (ES2019).

## Implementation Plan

- `dynamic-string-replace.ts`: such a RegExp, where it inherits `RegExp.prototype` (`whereInherits`), finds the realm's
  @@replace, so the arm is `regexpSymbolReplace`, the steps the realm's function already runs. One that does not inherit
  it is a string search.
- `ordinary-to-primitive.ts`, `dynamic-value-chains.ts`: `rootToString` takes the arm of an absent method. A chain
  without the root has no `toString`, so the algorithm goes on to the next name and ends at the TypeError. The run-time
  walk that a program with `setPrototypeOf` had now serves `Object.create` too, and `ROOTLESS_CHAIN` is gone.

`String.prototype.split` keeps its abort for a subclass's RegExp: its species constructor is not covered here.

## Acceptance criteria

- The three files pass; no control file that passes on main fails.
- No second form of @@replace or of the chain walk.

## Result

- The three files pass (census, IR path). 222 control files (named groups, `Symbol.replace`, `Object.create(null)`):
  15 fail, all of them in CI's run of main 3c1422984461 too.
- The four rows of #8211 and one of #8441 that expected the aborts now compare with Node in
  `tests/issue-9248-other-prototype-chains.test.ts`.
- 805 programs of `scripts/prepared-byte-identity.mts`: the same bytes as main 07234d96c.
