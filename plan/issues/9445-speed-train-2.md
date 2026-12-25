---
id: 9445
title: "Land the integer and the array PRs together (searches, remainders, Math methods, instance arrays, objects without a heap)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9423]
related: [9110, 9133, 9150, 9165, 9173, 9178, 9205, 9224, 9277, 9305, 9309, 9320, 9373, 9383]
---

# #9445: speed trains 2 and 3

## Problem

PRs 9055, 9097, 9213, 9214, 9215, 9216, 9225 and 9239 keep integers as integers. They were written before #9313, #9356 and #9381,
which changed the same passes on main and in train 1 (#9423).

PRs 9004, 9063, 9091, 9148, 9155, 9208 and 9248 prove more about objects and arrays. The object flow they extend was changed by
#9302, #9188 and #9410 since.

## Implementation Plan

One merge commit per topmost PR, heads unchanged: 9097 (contains 9055), 9225 (contains 9213 to 9216), 9239, 9208 (contains 9004,
9063 and 9148), 9091 (contains 9155) and 9248, on top of train 1.
Acceptance: the changed tests of every PR pass, the speed guard shows no loss, a test262 sample is unchanged.

## Conflicts and how they were resolved

- **New values of a pass**: the PRs' `FreshValues` is gone. All passes use main's `NewValues` (`new-values.ts`).
- **9097** (`inline-small.ts`): the PR's structure with main's `freeOperations`. `unfoldRecursion` uses the same `inlineBody`.
- **9097** (`CallGraph`): one graph with an optional filter, in place of a second walk over the calls.
- **9225** (`counter-bounds.ts`): relations include `eq` and `ne`. `orderOf` stays for the searches, which need an order.
- **9225** (`program-middleend-ir.ts`): a program with checked proofs (#9356) skips `mathOfIntegers` and `divideIntegers`, as it
  skips the other passes that rely on the ranges.
- **9239** (`runtime/verify.ts`): the PR's table replaces the four functions; it got rows for `i32.rem_s` and `ref.eq`.

## What only the combination showed

- **9097 with #9300**: the value bridge read the units of a string from an `externref`, while the operation takes a native string
  now. Every program with an exported untyped function failed to compile. The bridge converts the value.
- **9097 with 9225**: the slots that `splitTestedValues` adds hid the searches. `plainSlotsToValues` takes the slots back that no
  loop or branch changes, also those of an i64, before `searchInRuns`.
- `issue-9110`: the ranges now prove more about the test program, so its last call uses larger numbers.

## The array and object PRs

- **9208, 9091** (`sealed-callables`, `sealed-calls`, `from-ast`): one function lifts the bodies that a direct call enters, for the
  classes of #9150 and for main's constructors.
- **9248** (`number-vector-elements.ts`): `provenArrays` visits every known source, so that the modules of #9165 take part, and
  the vectors that functions share (#9302) keep their own groups.
- **9248 with #9377**: an array that is no number vector has no group. The index proof asked such an array whether it is shared and
  crashed; it now has no allocation there. The new row of `issue-9377` lengthens one in a function.
- `issue-9377`, "an Array of the program": the method's result became a Wasm array (#9383), which the row did not mean to test. The
  row returns an array of a call instead.
- Moved to keep the files below the size limit: `arrayTypes` to `source-number-vectors.ts`, `knownClosureSignature` to
  `known-closures.ts`, `passedOn` and `destructuredValue` to `value-places.ts`.
