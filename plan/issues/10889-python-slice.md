---
id: 10889
title: "Python AOT: support slice hashing, copying and cyclic garbage collection"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10623, 10858, 10881]
---

## Problem

The staged frontend could construct and compare slices but refused their
representation, hashing and reduction. It could also keep an ambiguous weak
reference to a disconnected cycle after explicit collection.

## Implementation

- Share the ordered start, stop and step fields across comparison, formatting,
  dictionary keys, hash inputs and pickle reduction.
- Compile the original slice_hash from the pinned CPython 3.14.6 source with
  the existing WASI SDK build. Invoke Python component hash methods before
  entering the import-free kernel.
- Expose the reduction protocol to the original copy and pickle implementations.
  Count slices among GC candidates and invalidate reachable callback-free weak
  references when a complete root walk proves the referent is gone.

## Verification

Run the new slice protocol cases on both direct backends, including collisions,
nested aliases through all pickle protocols, and a cycle with a live external
owner. Check that the generated hash kernel is reproducible with --check.

Compare the unchanged CPython test_slice suite with the embedded reference on
the integrated Python branches. It also exercises the existing work on
slice.indices in #10881 and suspended generator roots in the finalizer branch.
