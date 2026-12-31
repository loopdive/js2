---
id: 10680
title: Read collection sizes through the authenticated prototype getter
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
related: [7933, 10353, 10644, 10672]
assignee: ttraenkler/codex-astra-collection-size-read
---

## Implementation Plan

A repeated read of a collection's size searches the receiver and its
prototype, constructs an empty argument vector and dispatches a getter.
Extend the existing literal probe for inherited collection members.
Use the live descriptor, exact getter identity and existing size reader,
including its receiver check. Preserve all uncertain reads on the
general path. Keep the table search and argument protocol shared.

Check own shadows, replacement, deletion, prototype changes and
incompatible receivers in tests/issue-10353-wide-prototype-reads.test.ts.
Compare full packages with all three outputs from each compilation.

## Verification

The inherited reader shares the table lookup and the ordinary data
case. It uses the registered getter object and the existing brand
check. A changed getter, a tombstone or a missed key still takes
the general path. The test changes the slot hint after validating the
result to check that the original reads actually used the probe.

Eliminating empty argument lists left a repeated allocation below the
32 MiB threshold for checking memory at function exit. In a separate
experiment this raised native peak memory from 53 to 87 MiB. Check
whether to collect from 16 MiB instead. Keep the existing work and
survivor checks, loop limits and recursion threshold. The regression
test discards a 20 MiB temporary while a smaller replacement survives.

The two test runs passed 150 and 106 cases, with five in common.
Six paired runs per package used a single compilation per revision
for all three outputs. Both calls in each process were verified.
For Lodash warm medians in milliseconds moved from 553.5 to 541
natively, 581 to 573.5 in linear memory and 1140.5 to 1104.5 on
WasmGC. The native peak is now 46 MiB. The four control packages
showed small changes in both directions. The full conformance run
remains with the merge queue.
