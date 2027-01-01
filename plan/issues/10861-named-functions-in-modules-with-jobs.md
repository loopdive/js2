---
id: 10861
title: "Functions passed by name are known in programs with promises too"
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
related: [10817, 10790]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 6
  reason: "2027-01-01: the scan has to enter the `try` that a job queue puts a module's start in; named-functions.ts has no other walk of nested code that could be shared."
---

# Functions passed by name are known in programs with promises too

## Problem

#10817 gives `binarySearch(types, type, getTypeId, compareValues)` a version that calls both functions directly. In tsc 5.9.3 the version
called `getTypeId` directly, but `compareValues` still through the dispatcher (seen in the machine code, 2027-01-01). Not one function of
the module was known by its name there.

`named-functions.ts` reads the stores at the start of a module. If a program has a job queue, `runningJobs` puts the start of each module
into a `try` that runs the last jobs after an error, except for scripts and modules with top-level await. The scan ended at that `try`.

## Implementation Plan

- `fromEntry` in `named-functions.ts` goes on inside of a `try` that the start of the function runs into. Nothing else changes: the
  variable still has to get `undefined` and then the function there, and no other store.
- Acceptance: a program with a promise has the same versions as one without; tsc's `binarySearchKey` calls `compareValues` directly.
