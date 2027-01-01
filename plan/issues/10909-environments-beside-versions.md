---
id: 10909
title: "A local function stays an object because of a version of another one"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: performance
sprint: current
related: [10433, 10570, 10748, 10790]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 24
  reason: "2027-01-01: the passes know the original of a version instead of guessing it by the layout. That takes a map in DerivedUnits and its way to the two users."
---

# A local function stays an object because of a version of another one

## Problem

`shareDirectEnvironments` (#10433) makes a local function that is only called a plain environment: no function object, no cell for its
name. A version of a function (#10748, #10790) keeps the environment of its original, which therefore must not change. The pass did not
know which original that is, and left every function alone whose captures have the same types as those of any version.

tsc 5.9.3 has 1,711 versions for callbacks alone. In `createTypeChecker` and the larger functions in it, the recorded refusals for this
reason were 566, and none of these functions has a version (log of a compile of 2027-01-01). `checkTypeRelatedTo` makes 98,643 times
30 closures and 31 cells on a project with very large types, about 2.8 KB each time.

## Implementation Plan

- `DerivedUnits` knows the unit that each version was made from (`originOf`), by the role of its provenance.
- `ClosureUses` keeps the environments of exactly these originals. Only versions are
  called without a closure that names them, so the comparison of layouts goes.
- `guessParameters` gets the sharing of environments as a function instead of what that needs, so it does not know of versions.
- Acceptance: a function beside a version of another one with the same captures has no cell and no object; the original of a version
  keeps its environment; answers as before on both backends.

## Result

tsc 5.9.3 as a trained native program, 2027-01-01, both builds in turns on the same box (Linux x64, clang 18, ThinLTO), with and without
this change, on a tree that also has #10891:

| | before | after |
|---|---|---|
| Wasm module | 140.6 MB | 136.0 MB |
| native program | 180.9 MB | 175.0 MB |
| 675 files, median of 3 | 1.34 s, 681 MB | 1.29 s, 666 MB |
| very large types, 2 runs | 15.30 and 15.46 s, 2,463 MB | 15.15 and 15.32 s, 2,424 MB |

Output and status are the same as from Node on the two projects that were compared. The gain in time is small: what
`checkTypeRelatedTo` makes for each call is mostly the captures of its inner functions, not their cells.
