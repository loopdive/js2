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
- `ClosureUses` keeps the environments of exactly these originals. A called body that no closure names and that is no version still
  keeps all environments of its layout, as before. One that nothing calls keeps none.
- `guessParameters` gets the sharing of environments as a function instead of what that needs, so it does not know of versions.
- Acceptance: a function beside a version of another one with the same captures has no cell and no object; the original of a version
  keeps its environment; answers as before on both backends.
