---
id: 10673
title: Spread consecutive Symbol ids across ordinary property tables
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: backend
goal: performance
related: [2866, 3518, 8482]
assignee: ttraenkler/codex-astra-symbol-hash
---

## Implementation Plan

Consecutive Symbol ids start in neighboring slots of an open-addressed
property table. A lookup on a prototype can spend most of its time
walking through the same cluster of unrelated names.

- Use the existing multiplicative fold for the Symbol arm of
  buildObjectHashBody in object-key-bodies.ts. Keep equality on the id,
  the probe order, the cache format and the string hash unchanged.
- Share the hash mask and the single UTF-16 mixing step with the
  counted loop. Keep the emitted string instructions identical.
- Exercise well-known and fresh Symbols across deletion, table growth
  and reinsertion in issue-3518-native-object-key-foundation.test.ts.
- Verify results in the three output formats and compare repeated
  searches with the parent on whole programs, including string-heavy
  controls. Count collision steps separately from timing.

## Validation

- Type checking and 106 tests in 12 files passed. A separate mixed-key
  program kept both outputs on all three targets across deletion, table
  growth and reinsertion.
- In separate instrumented runs on 600e84abc9, the two busiest programs
  needed 96.9% and 60.8% fewer advances to the next property slot.
- Timed uninstrumented builds against c226ccb0b1 in ten alternating
  pairs per program. All three targets were built together per input.
  The two busy programs had 57 faster warm pairs, one tie and two slower
  pairs out of 60. Median paired changes ranged from 1.39% to 4.79%
  less time. On three controls the changes stayed within 0.52% either
  way. Both Wasm outputs grew by 17 bytes per program.
