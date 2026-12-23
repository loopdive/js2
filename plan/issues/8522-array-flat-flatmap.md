---
id: 8522
title: "Array.prototype.flat and flatMap on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: array-methods
goal: ir-full-coverage
related: [8409, 8512, 8518]
depends_on: [8518]
# 2026-12-22: two names in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8522). The catalog is the list itself; there is nothing
# to split.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8522 -- Array.prototype.flat and flatMap on the Prepared path

## Problem

The Prepared path has neither method: `[[1], [2]].flat()` ends at "call through a value of a built-in the realm cannot
call". 47 test262 files use them (their two directories and every other file outside `Iterator` that names them); 8 pass
on #8518's head 4f97101982.

## Implementation Plan

A module `dynamic-array-flat.ts`, of steps that exist:

- `flat` (§23.1.3.13): receiver, length, `truncatedNumber` for the depth, `arraySpeciesCreate`, then FlattenIntoArray
  with `presentElement` and `appendAt`. The specification recurses; the loop here is one walk over the innermost open
  array, and the outer ones wait in a realm array. So a deep nesting cannot exhaust the stack, and the generated code
  holds one copy of the walk.
- `flatMap` (§23.1.3.14) is an iteration of `callbackMethod`, like `map`: it takes the visitor, and appends the present
  elements of a mapped Array with a second loop. It needs no list of open arrays, as it goes down one level only.
- Quality criterion: no copy of a receiver, species, callback or append step; no change to an existing module but the
  three lists that name every method.
- Correctness: depth conversion, holes, order of the TypeErrors, an array that changes while it is read, no inherited
  setter.

## Result

Measured 2026-12-22 against #8518's head 4f97101982.

- test262, the 47 files: 8 to 26 pass, none lost. Of the 21 others 10 need a species constructor the realm does not
  run, 2 the call of a Proxy, `methods-called-as-functions.js` traps without a named abort, and 8 stop at limits
  outside these methods (literals with a dynamic value of a narrower type, `with`, `Symbol.unscopables`,
  `Object.create(null)`, closures in closures).
- Measured again 2026-12-23 on #8518's head f23a3c556b, whose main runs species constructors (#8441), with every file
  outside `Iterator` that has either name: 41 of 49 pass, none is lost. Of the eight others 2 need the call of a Proxy,
  `methods-called-as-functions.js` traps without a named abort, and 5 stop at limits outside these methods.
- `tests/issue-8522.test.ts`: 15 programs. 14 agree with node, a species constructor that answers a Proxy aborts by name.
- A nesting of 20,000 arrays flattens here; node throws a RangeError for it.
- Time, 1,000 pairs, ten calls and the filling: `flat()` 6.5 ms, `flatMap` 4.1 ms, `[].concat.apply([], a)` 7.0 ms;
  node 0.6, 1.3 and 0.5 ms (load 70 on the machine).
- Programs without the two names keep their bytes.

### Not covered

- A species constructor that answers a Proxy aborts by name, as in `splice`. So does the call of a Proxy.
- A non-empty String receiver (`Array.prototype.flat.call("abc")`) aborts by name, as in `slice`, `map` and `filter`:
  #8610.
