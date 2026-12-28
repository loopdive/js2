---
id: 10295
title: "Observe packed scanner and prototype reads through the shared emission helper"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: testing
area: compiler
goal: performance
related: [7682, 8047, 8092]
---

## Problem

The inherited scanner and normalized prototype read tests inspect the
emitter argument directly. Both fail on main when the encoder receives
packed code. The scanner probe visits an undefined body. The normalized
probe searches an undefined instruction list for a call.

## Implementation Plan

Use the shared lastEmitted helper in compileScanner and compileReads.
Observe the code that runs behind each public entry. Keep the original
binary and instrument a copy. Preserve the existing semantic rows, hit
and miss counts, callback ordering and assertions on warm lookups.

Reproduce both failures on main. Run both tests with the repaired
observer and check related scanner and receiver fixtures. Verify the
change only touches the tests and this issue.

## Results

The shared helper unpacks the captured program and presents its GC
instructions. The scanner wrapper now calls a receiver view. Its three
inherited targets share one guard. Count each successful method test,
reject calls anywhere inside the group and keep separate counters for
entry to the parent helper and both actual table searches. The cold
scan enters the helper three times. Two further scans reuse the methods
six times without another entry or search. Mutations can reenter the
helper while retaining a valid descriptor.

A string read can be inlined into the witness. Count the result of the
shared method reader on both exits before argument effects or fallback.
The original saved-method read on the prototype has an object receiver
and remains outside the primitive counts.

Both tests failed on unchanged main and passed with the updated
observers. The same cases passed on the combined layout experiment.
All original semantic rows and expected counts remain. No production
code or benchmark input changed.
