---
id: 10569
title: Reserve index checks for array ownership queries
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Use the single-use proof in direct-method-calls.ts to discard a fixed
Object.prototype read only when the direct predicate consumes it alone.
Reuse the already identified method receiver instead of peeling the same
coercions twice. Move the guard against separate indexed storage in
array-own-key-test.ts inside the array test in plain-own-entries.ts.
Keep a single brand and count check shared with symbol reads. Keep one
table search with the existing collision, tombstone and module guards.

Compare numeric, empty and ordinary keys on objects, arrays, wrappers and
exotic receivers against Node on both standalone backends. Check that the
generated closed predicate no longer loads the root prototype and that
observable reads remain. Measure native loops against the previous build,
Bun and V8. Check the effect on recursive equality and on array lookups.

## Verification

The Wasm counter test in issue-10492-dynamic-lookups now sees two full
lookups instead of five in eight probes. The method test in issue-10562
also checks the absence of the unused prototype load. Both assertions
fail on 09d886ae24 and pass with this change.

On arm64, four million alternating queries for "0" and "2" on an object
with only the former name took 13.17 ms instead of 96.87 ms in JS2 native.
Node 24.24 took 20.51 ms and Bun 1.5.0 compile took 31.32 ms. Medians over
32 fresh processes per engine after 1,000 warm-up calls. Ordinary names
still trailed Bun. Neither recursive equality case showed a clear change.
