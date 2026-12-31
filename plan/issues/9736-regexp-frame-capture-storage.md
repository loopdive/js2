---
id: 9736
title: "Reuse the capture storage of a popped RegExp frame"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: regexp
goal: performance
related: [3673, 9728]
---

# Reuse the capture storage of a popped RegExp frame

The marked 18.0.2 dynamic npm sample spent 70% of CPU samples inside
__regex_run in a local integration of 56ecf037fbeb6 and the literal table
change. Eleven inputs pushed 11,654 frames, 11,434 with captures or scratch
slots. The pushes copied 288,064 bytes into newly allocated arrays. A
prototype on reassembled Wasm took about 5% less time in both orders.

## Implementation Plan

In src/runtime/wasmgc/values/regexp-vm-arms.ts have pushFrame read the
inactive slot before snapshotCaps. When it contains a frame with enough
storage, overwrite its capture array. Keep the existing copy of exactly
NSLOTS and never share live slots or lookaround snapshots. Use the same
neutral instructions for WasmGC and linear memory. Keep the legacy emission
unchanged. Share the slot lookup and capture guard instead of duplicating
them for the targets.

Verify backtracking, repeated calls, changing widths, recursive assertions
and stack growth against Node on both targets. Check the selected test262
RegExp cases and full HTML for all eleven inputs. Measure allocation counts,
warm paired time and module size against an unmodified build.

## Results on 2026-12-26

The Prepared VM now reads the slot once, uses its existing array when large
enough and writes only the active prefix. A missing frame supplies the same
empty array as a capture-free program for the capacity test. The snapshot
and restore builders share the predicate for capture and scratch slots.

On 56ecf037fbeb6, Node 25.9.0 arm64, marked 18.0.2 with runtime seed 4381,
WasmGC O4 with names, warm operation medians were 36.10 µs before and
33.81 µs after against 2.42 µs on V8. The median paired time fell 5.9%
over 32 alternating pairs of 2,400 calls in two orders, 30 faster. The
module grew from 1,175,772 to 1,175,804 bytes.

In separately instrumented copies, the 11 warm inputs allocated 881 split
snapshots instead of 11,434. Their array payload fell from 288,064 to
31,124 bytes. Lookaround allocations stayed at 2,225. These are allocation
counts and payload sizes. The pool can retain a larger array than the
current pattern needs.

Both backends matched Node on all eleven HTML outputs, with zero matches
for a deliberately different seed. Six focused suites passed (61 tests).
The honest standalone IR run passed the 61 selected Test262 cases from
S15.10.2.3 and S15.10.2.6.
