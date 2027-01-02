---
id: 11091
title: Follow collisions in one lookup for literal property reads
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [10353, 10590, 10680, 10880]
assignee: ttraenkler/codex-astra-table-search
---

## Problem

The literal reader checked two buckets. On two collisions it tried record
shapes, entered the general reader and searched the table again from the
original hash. A separate, instrumented run of the second full render of
150 pages of 500 products each encountered two occupied, nonmatching
buckets 1,001,850 times. The third bucket held the key 851,850 times and
was empty 150,000 times. Counters were absent from the timed builds.

## Implementation Plan

Start the continuation at the hash in the literal's place plus the two
direct probes, masked by the current table length minus one. Both stages
use the same slot calculation. On two collisions the next load visits the
first unchecked slot. On an earlier miss this is only a hint. It may
probe an unrelated chain, or wrap to the start in a two-slot table.
In particular a collection lookup can reach a closure's own table for
the first time here. Only a live data entry matching the exact key may
answer. A miss or an accessor leaves the complete operation to the
ordinary getter with the original receiver.

The comparison requires identity, so use the same comparable reference
cast as the direct probes. Reading a hash from an actual string still
requires its concrete type. The property table, array-key and symbol
callers all mask the initial index by the current capacity minus one.
Each successor is masked again. The table and mask do not change between
loads. This permits the shared identity search to use the existing masked
index proof. The empty-table trap remains. The ordinary property table
grows before it runs out of free slots, counting deleted slots as used.

## Validation

- The wrapping test reads the second, third and fourth colliding entries
  100 times each. The two longer searches need one and two steps. The
  old reader took 713 steps including setup and exceptional cases, above
  the test ceiling of 399. Both targets pass. Starting one bucket too
  late would miss the lower bound. The test also covers a free slot,
  a deletion, an accessor and a proxy.
- Two older path checks failed on the baseline after the programs
  returned the right values. One test now writes a computed key on a
  receiver also used by the size reader. It retains the wrong-hint test.
  The other uses the same writer to change a numeric field after the
  setter and read-only misses. Count the single execution of the writer.
- 155 tests across 12 files, type checks and source gates passed. The
  extended collision case also passed in a separate six-case run.
- Rejected a loop starting in the direct reader. At 20 million second
  slot hits it took 104 ms in the GC target against 93.5 ms previously.
  The measured change keeps that loop outside the direct reader.

## Measurements

On macOS arm64, compare d2e2cfad18 and the change in rotating order.
Each source was compiled once per version at level 3 from one IR for all
three targets. Both versions used the exact Linear module as input to
native compilation. No training data. The controls read regular objects
20 million times, alternating between a pair with the same bucket depth.
In the third-slot case one object has a deleted middle entry. Medians in
ms from twelve processes per version, with all sums checked.

| Target | First slot | Second slot | Third slot | Faster pairs at third | Missing after two |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 64.5 → 65 | 63.5 → 64 | 109 → 99.5 | 10/12 | 151.5 → 147.5 |
| Linear | 69.5 → 69.5 | 74 → 74 | 131.5 → 118 | 12/12 | 204.5 → 193.5 |
| WasmGC | 99 → 99.5 | 95 → 93.5 | 161 → 148.5 | 10/12 | 249.5 → 239.5 |

A separate six-round control with earlier misses showed mixed times.
In particular the GC target took 214 rather than 209 ms on one pair
of missing-key objects. The offset is a hint and does not guarantee
a shorter search on a miss.

For the applications below, eight rounds used fresh processes and rotating
order. Both calls in each process returned the expected answer. Each
cell gives the median of the second calls before and after the change,
in ms. The two references were timed in each round as well.

| Application | Native | Linear | WasmGC |
| --- | ---: | ---: | ---: |
| React server rendering | 526 → 533 | 657.5 → 642.5 | 1022.5 → 1001 |
| Zod | 572.5 → 563.5 | 664.5 → 662 | 1065.5 → 1063.5 |
| Lodash | 447.5 → 446 | 485.5 → 493 | 983.5 → 991.5 |

The medians of the individual paired time changes ranged from -1.75%
to +1.37%. Zod finished sooner in six, six and five pairs respectively.
No consistent application speedup. With process start and the first call,
the Lodash GC variant was slower in eight of eight pairs (1118 → 1130.5
ms), and native React in seven of eight (512 → 530 ms). The improvement
in the collision loop does not carry over to those startup measurements.

Only for build timing, each target was compiled separately in six fresh
processes per version for the short collision control. The module hashes
matched the joint builds. Median wall times from the compiler call were
2238.9 → 2242.8 ms for native including linking, 1157 → 1155 ms for
linear memory and 1061.2 → 1050 ms for GC. The linear module changed
from 120064 to 120021 bytes and the GC module from 78424 to 78430.
No meaningful build time change is established.
