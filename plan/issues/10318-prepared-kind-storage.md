---
id: 10318
title: Reduce live storage in the Prepared kind and bounds analysis
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9444, 9868, 9931, 10299]
---

## Problem

The full jsdom package-entry build ran into its 900 s limit. In a
diagnostic run of f3127f1d7a5fb7 with Node 25.9.0, the main thread
spent a complete sampling interval building the graph in passedKinds.
The heap had grown from 10.22 to 11.41 GB. 66% of that interval's
4,686 CPU samples were in the garbage collector. This includes other
live compiler data. The graph deserves an isolated measurement.

## Implementation Plan

Separate the fixed-point solver from the IR traversal in
src/ir/program/prepared-value-flow.ts. Keep the existing facts,
ordered edges, fallback for typed strings, filtered propagation and
bounds. Store the join and queued flags by value and avoid copying
the entire set of sources to initialize the work list. Return only
the answers, allowing temporary graph data to die before visiting
functions. Compare peak and retained storage after forced collection
on captured jsdom and Stylelint helpers and check every value's
ordered kinds and bounds. Check requeued cycles, block and slot joins,
repeat reads, learned facts and callers. Measure the uninstrumented
solver separately. Check emitted bytes and run scoped tests. A
phase improvement alone does not demonstrate a passing package.

## Verification

On 2026-12-28 with Node 25.9.0, compare against 052a1eb43dbc. Replay
mapPreparedValues on the captured helper subsets used for #10299. At
each phase collect twice and subtract the pre-traversal heapUsed plus
arrayBuffers baseline. Median of three pairs, in decimal MB. Retain the
per-function queries through the last sample.

| Subset | Values | Queue ready | Fixed point | First visit | After return |
| --- | ---: | ---: | ---: | ---: | ---: |
| jsdom, 147 functions | 19,884 | 6.07 → 5.54 | 6.18 → 5.59 | 6.17 → 5.23 | 6.18 → 5.30 |
| Stylelint, 275 functions | 127,115 | 30.80 → 27.67 | 31.68 → 27.64 | 31.68 → 25.73 | 31.64 → 25.76 |

The ordered kinds and bounds digests match for every sample. These are
phase samples on subsets, not the peak heap of the whole compilation.
In a separate replay without hooks, query every value after solving.
Four warmups then 32 alternating pairs, GC outside the timer. Median
time was 14.68 → 13.75 ms for jsdom (26/32 wins) and 76.14 → 68.04 ms
for Stylelint (28/32). Machine load varied during these runs.

- Compare the old and new graph on 2,048 generated graphs (seed 10318,
  89,039 values, 178,078 edges), including sparse pages, cycles,
  filters and bounds. No mismatches.
- scripts/prepared-byte-identity.mts agrees on all 805 rows. All 781
  emitted binaries are byte-identical. Both versions refuse the same
  23 cases and throw on the same one.
- Five focused suites pass, 52 tests including the new graph controls.
  Typecheck and formatting pass.

## Review

An independent lifetime check found that the first implementation kept
the edge graph live in a closure while visiting functions. Isolate
construction in solveProgramKinds and bind the returned queries to
Answers alone. With two IR bodies, Node's v8.queryObjects reported
0/1/1/0 live KindGraph objects before, during the two visits and after.
The revised run reports 0/0/0/0. Weak references to the graph and its
edge filter clear while the retained queries still return the same kinds.
