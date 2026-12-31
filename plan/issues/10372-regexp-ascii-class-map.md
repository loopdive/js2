---
id: 10372
title: Index ASCII members of repeated RegExp character classes
status: done
completed: 2026-12-28
assignee: ttraenkler/codex
updated: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [10315, 10355]
---

## Problem

The dynamic npm workloads on 7e2f804bd0fc (main f1b0a7d3 with the
assertion changes in PR 10143, December 28) make 2,348 calls to
`__regex_class_match` in 11 marked operations and 2,024 in 11 lodash-es
operations. The corresponding runs in Node 25.9.0 produce checksums
826 and 595. The marked expression for inline text uses bit tests in
V8. Our matcher repeatedly walks the same sorted intervals for the
same ASCII units. The counts measure work, not time saved.

## Implementation Plan

Use one definition of the optional ASCII index in the native RegExp
runtime. Construct the index when the pattern compiler copies the
merged ranges into a class table. Keep the existing count and bounds at
the offset every consumer already knows. The matching helper can test
one bit before searching the intervals. Single intervals keep the
existing direct comparisons. Literal tables, non-ASCII input and classes
without an index retain the interval search.

Before adding an entry, check one bucket in the parser's temporary
range pool. Confirm the full normalized interval list including all
non-ASCII endpoints. Reuse an offset only on exact equality. Negation
and code-point handling stay with the opcode.

## Acceptance

- Cover word boundaries, high and inverted ranges, flags, empty and
  repeated classes, lookarounds and both native backends against Node.
- Reuse the matcher for split, regular and assertion paths without
  introducing a separate dispatcher or changing the step budget.
- Check indexed hits on the actual npm workloads. Measure the complete
  operations against the same base and Node in both orders. Report
  startup, code size and memory cost separately.

## Implementation

Only dynamically compiled classes with multiple ranges get an index.
The four 32-bit words and a negative marker precede the existing range
count. Ordinary table entries end in a nonnegative upper bound or an
empty count. The matcher checks the offset before reading the marker.
Without the runtime pattern compiler the generated helper omits this
branch entirely. Mixed modules can run both table formats.

The first version increased the observed marked class tables from
50,212 to 53,672 bytes. Repeated classes had copied hundreds of identical
Unicode ranges. Eight temporary slots now remember recent offsets in
the same pattern. A bucket collision costs at most one comparison against
the current list. A miss appends a fresh entry. The temporary 32-word
pool has room for 12 pairs instead of 16 before growing. It is discarded
after emission. This does not measure peak process memory.

## Measurements

The release comparison uses main `14f701a5dce7` on December 28, 2026,
independent of the assertion change. Both packages used the same
standalone dynamic npm workloads under Node 25.9.0. All four Prepared IR
WasmGC modules used verified O4 and zero imports. Separate instrumented
copies of those exact binaries counted the class matcher entries and
its fast return. Counts cover eleven operations starting with seed 4381.

| Workload | Indexed matches or misses / helper calls | Program steps in both | Observed class table bytes before → after | O4 bytes before → after |
| --- | ---: | ---: | ---: | ---: |
| marked 18.0.2 | 2,216 / 2,249 | 13,679 | 50,212 → 24,392 | 978,771 → 887,478 |
| lodash-es 4.18.1 | 2,024 / 2,024 | 5,968 | 1,092 → 780 | 271,385 → 271,412 |

The table sizes sum the i32 payloads in the 25 and 3 observed programs,
respectively. Both polarities used the fast return. Dispatched instructions,
positions, direction and step counts matched in the two traces. A separate
comparison checked the original interval list and all 128 bits at each
indexed instruction, 45,952 bit checks for marked and 3,072 for lodash-es.
Both checksums matched Node (826 and 595).

The single compilation measurements in seconds include optimization.
Concurrent machine load varied. They are useful for reproducing the run
and do not establish a compiler speedup.

| Workload | Prepared compile before → after | O4 before → after | Whole compile before → after |
| --- | ---: | ---: | ---: |
| marked | 15.015 → 9.334 | 7.560 → 7.707 | 22.580 → 17.043 |
| lodash-es | 4.684 → 4.539 | 2.434 → 2.826 | 7.121 → 7.369 |

### Validation

The 14 focused Vitest files exercised both WasmGC and Linear, including
the separately linked engine, Unicode ranges and the step limit.
102 of 103 tests passed. The same test for a RegExp subclass in
`tests/issue-9992-regexp-flags-word.test.ts` trapped with RuntimeError
on an unmodified archive of `14f701a5dce7` (12 of 13 in that file).
On both builds the body of the subclass getter Mine_get_dotAll was unreachable. An explicit read of dotAll restored it in a control. The original expectations are unchanged. The updated class-prefix tests
include all word boundaries, negative cases, a literal that requires the
shared VM, collisions with different middle ranges, and Unicode classes
with identical ASCII members. This run did not cover all Test262 editions.

To reproduce the dynamic builds, run the following command separately
on each revision. Use distinct output directories for each revision.

```sh
mkdir -p .tmp/check
for package in marked lodash-es; do
  node --max-old-space-size=6144 --max-semi-space-size=128 --stack-size=4000 --import tsx \
    scripts/generate-npm-compat-report.mjs --only "$package" --perf-only --no-write \
    --lane standalone-dynamic --preserve-debug-names \
    --inspect-binary ".tmp/check/$package.wasm" --partial-output ".tmp/check/$package.json"
done
```

### Warm operations

Eight Node processes per package each loaded two instances of each
Wasm build alongside the native npm package. They rotated their order
in balanced groups of ten, with opposite initial orders on alternating
processes. All instances had zero imports and passed 84 prefix checks
against Node before warm-up. Every batch checked the workload checksum
at seed 4381. The checksums cover output lengths. They cannot establish
complete equality of rendered documents.

Each process discarded 120 batches per variant and recorded 480 more.
A batch had 121 operations for marked or 385 for lodash-es. The times
below are medians after averaging the two copies of a build per batch.
Paired savings are the median across groups of their median fractional
savings. The intervals resample complete processes within each initial
order (2,500 replicates). Concurrent machine load varied.

| Workload | Main µs/op | Candidate µs/op | Node µs/op | Paired time saved | Approx. 95% interval |
| --- | ---: | ---: | ---: | ---: | ---: |
| marked | 22.023 | 21.244 | 2.804 | 3.91% | 3.20% to 4.91% |
| lodash-es | 7.333 | 7.246 | 0.692 | 1.35% | 0.73% to 1.94% |

All eight marked processes and six lodash-es processes favored the
candidate. Individual process savings ranged from 0.67% to 7.11% for
marked and −1.04% to 3.05% for lodash-es. The grouped duplicate controls
differed by at most 0.18%. Node is still substantially faster.

### Startup

Medians in milliseconds across six fresh processes per build, rotating
the order of the two Wasm variants and Node. The module column measures
Wasm compilation or the native package import. Setup prepares the npm
fixture. The rest includes process startup and harness work. The first
batch contains eleven operations. These small samples include slower
instantiation in both cases and a slower first batch for lodash-es.

| Workload | Setup | File read | Module | Instance | Explicit init | First batch | Process rest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| marked main | 4.60 | 0.25 | 2.59 | 3.09 | 0.00 | 31.29 | 212.10 |
| marked candidate | 5.00 | 0.34 | 2.88 | 4.22 | 0.00 | 30.31 | 199.70 |
| marked Node | 3.86 | — | 6.11 | — | — | 13.27 | 39.50 |
| lodash-es main | 8.62 | 0.18 | 1.43 | 0.89 | 0.00 | 3.67 | 49.68 |
| lodash-es candidate | 7.74 | 0.18 | 1.25 | 1.48 | 0.00 | 4.12 | 49.94 |
| lodash-es Node | 9.59 | — | 174.69 | — | — | 0.43 | 49.46 |

SHA-256 prefixes of the uninstrumented O4 binaries in the timing runs,
checked against the trace inputs, in main and candidate order.
Marked used `7f85a37e6021` and `9e01ff56574c`. Lodash-es used
`5c1fde5b9988` and `53d5b8f812d2`.
