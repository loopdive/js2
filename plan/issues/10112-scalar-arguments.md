---
id: 10112
title: Pass small private argument vectors as scalar parameters
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
sprint: current
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: npm-library-support
related: [7562, 7717, 9835]
---

## Problem

The two-argument clsx benchmark still allocates an extra-arguments vector at each direct call even
after the length projection. The body takes the frame, reads the count and indexes the vector.
Both arguments have already been evaluated. The vector itself never reaches JavaScript.

## Change

Only a publication with zero formals immediately followed by a direct, zero-parameter unit call is
eligible. The private copy gets the actual carriers in evaluation order and a constant argument count.
Replace indexed vector reads with the same unsigned saturating conversion and an undefined default.
Count all vector uses to rule out escapes. Leave the shared frame cleared as after normal entry.
Keep the original for indirect calls, other arities, escaped vectors and additional frame readers.
Compact, quick-build and JS-hosted programs skip this specialization. Limit growth to one extra
version of at most 192 original SSA values per callee, with one to three arguments.

Apply this after string length projection. Four existing length tests on ef1956a9 lost the projection
because a folded test left a constant between the call and its cast. Walk over constants alone and
keep the call at its original position. Drop stale effect summaries on both call rewrites.

## Evidence

- On Node 25.9.0, all ten new cases across linear and standalone and all twenty length tests passed.
  The broader eight-file run passed 135/137. The two remaining expectations about reassignment of
  arguments (#7562 and #7717) also failed on an unmodified ef1956a9 source archive.
- Unmodified clsx 2.1.1 standalone O4 drivers, paired checksums 14 dynamic and 7 static, nine pairs
  per official lane. Separate interleaved comparison against ef1956a9 and Node used 30 groups of
  400,000 iterations per variant following six warmup groups. Runtime seed 3748. Dynamic median
  45.30 to 39.21 ns, 13.55% less time paired, faster in 30/30. Static median 26.50 to 20.44 ns,
  22.56% less time paired, faster in 29/30. Corresponding Node medians were 24.60 and 8.92 ns.
  The two final binaries match the paired candidate hashes. Sizes decreased from 67,581 to 67,532
  and from 67,090 to 67,050 bytes. Concurrent local builds make these development measurements.
- The result covers the two specified calls only. Do not copy these values to the production history.
  Rebuild and compare the affected editions in the regular queue.
