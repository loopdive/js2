---
id: 7799
title: "Complete a proved native Array.pop in Prepared standalone"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7723, 7797]
sprint: current
---

# Complete a proved native Array.pop in Prepared standalone

Acorn uses ordinary Array.pop to remove context and scope stack entries. The general algorithm reads and converts length, retrieves an element, deletes it and sets length through the Array define path.

## Implementation plan

- Try a direct native operation after builtin identity dispatch. Reuse the tail read's Array and own-data checks for a writable nonempty small length and a configurable own tail.
- Commit the existing tombstone update and set the checked length entry directly. Preserve the usual deletion flags, value clearing and live and tombstone counters.
- Retain the original algorithm for misses before any observable mutation. Test deletion order under read-only length, nonconfigurable entries, inherited getters, replacement methods and null values. Preserve the compiler boundaries and size limits.

## Verification

- On unchanged Acorn 8.16.0 with resident input against the checked Array read, the two 60-block orders reduced paired warm self-parse elapsed time by 2.15% and 1.16%. Medians were 56.50 to 55.00 ms and 55.97 to 55.45 ms, with 3.26 and 3.33 ms on V8. The reverse-order interval had an upper bound just below zero.
- Deno core parse improved by 1.83% in one order and the other order was inconclusive. The counted Acorn self-parse used the fast path for 6,424 of 6,424 attempts.
- Raw and O4 matched all 23 Acorn AST cases and Deno. O4 matched all 41,889 Acorn token labels and spans plus EOF. All 42 compatibility pairs across the three existing routes matched byte for byte.
