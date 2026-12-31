---
id: 10538
title: "IR: index native instruction owners by range"
status: done
sprint: current
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [7695, 9506, 9921, 10484]
assignee: ttraenkler/codex
---

# Index native instruction owners by range

TypeScript compilation is near the memory limit on runners (#10484). On
`94a46f0e` the native demand index stores another instruction number for every
occurrence in both views. The census already visits each owner's program
and projection in order, including nested buffers and async states.
One archived TypeScript 5.9.3 IR view contains 4,444,897 instructions in
22,959 owners. Two functions exceed 65,535 instructions and 32 are empty.

## Implementation Plan

- In `src/ir/program/native-string-value-demands.ts`, index half-open ranges
  by owner. Keep occurrence numbers, buffer identity and census data intact.
- Use the appropriate view in `native-value-definitions.ts` and
  `native-invocation-requirements.ts`. Check the ordering once for all readers,
  including `native-object-access-requirements.ts`.
- Test empty and large owners, differing views, nesting, malformed order
  and scope isolation. Compare time and retained heap on the saved boundaries.
  Check compiled bytes against main and report the scope of each measurement.

## Results

The index keeps three numbers per owner, independent of instruction count.
The invocation and definition readers skip the other view. The invocation
walk retains definitions for only the most recently queried owner. The property
reader no longer needs a second ordering check. An absent unit used to
select the entire census in a scoped kind query. It now yields no rows.

On 29 December 2026, Node 25.9.0, six alternating pairs on Apple M4 against
`94a46f0e`, these were medians for the index alone.

| Input | Retained JS heap, MiB | Indexing time, ms |
| --- | ---: | ---: |
| Captured ownership and buffer coordinates, one view | 46.27 → 2.80 | 251 → 140 |
| Same coordinates twice, as a synthetic two-view control | 89.42 → 2.80 | 431 → 162 |

The replay reconstructed the owner and buffer columns in traversal order
from 230 saved function batches. It timed only `indexNativeStringValueOwners`
and measured the difference in heap used after full collections with the
index live. It checked the identity, bounds and coverage of all owners.
The measurements exclude the input columns and the rest of the compile.
Garbage collection and competing jobs make individual readings noisy.

The focused suite passed 408 tests in 11 files including decoded programs,
async states and the new range controls. Type checking and lint passed.
The unoptimized marked driver compiled byte for byte as on the base in
both Linear (1,579,614 bytes) and WasmGC (1,041,684 bytes). Both targets
retained all 723 reported abort sites by count. This was an output parity
check only. In that single sequential run with competing jobs, Linear took
46.8 s on the base and 69.2 s with the change, WasmGC 33.7 s and 53.5 s.
The run does not establish a whole-compiler speedup.
