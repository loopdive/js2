---
id: 9617
title: "Linear memory: tests that the whole program shows to be needless"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9038
related: [8445, 8674, 9024, 9414]
---

# #9617: tests that the whole program shows to be needless

## Problem

On WasmGC the engine tests for null and for the type of an object. On linear memory our code does it, and #8445 leaves
such a test out only where the same function has shown it before. Whatever comes from a parameter, a call, a field or a
global is tested again. Acorn parsing itself (main 42e7ee0b, 2026-12-25, embedded benchmark) runs 31.2 million
conditional branches per parse, 24.0 million of which always go the same way.

Without any test for null, type or bounds, which is wrong, Acorn would be 5 to 8 % faster. That is the most this can
bring.

## Implementation Plan

An analysis of the whole program on the linear backend, after the start has run while compiling (#9024), so that it
begins with the objects that are really there and leaves out the code that only the start needed.

- `program-facts.ts`: the claims about each place, and the functions that rely on them. A claim begins as strong as can
  be, each reference that arrives weakens it, and its readers are lowered again until nothing changes.
- `places.ts`: the names of the places: fields, elements, parameters, results, globals.
- `known.ts`: what is known of a reference, moved out of `local-facts.ts`, and what holds for either of two.
- `first-facts.ts` and `held-references.ts`: where the host enters, and what memory and globals hold then.
- `heap-blocks.ts`: reads which object lies in a block of memory, taken out of `live-heap.ts`, which copies them.
- The lowering of a function is the analysis: it reads and writes the claims where it takes and leaves operands, so
  there is no second description of the operations.
- `withoutFinishedSetups` runs on the neutral program, before the analysis.

A build that does not optimize (#9477) goes without the analysis.

Acceptance: a test for each kind of place that a record arrives without a test, and that null and a wrong type still
trap; WasmGC output keeps its bytes; Acorn's branches go down by at least 2 million per parse.
