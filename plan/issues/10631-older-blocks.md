---
id: 10631
title: Skip the largest run of older blocks without references to moving objects
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: backend
sprint: current
goal: performance
related: [9441, 10191, 10598]
assignee: "codex/astra-old-blocks"
---

## Problem

The in-place collector visits older blocks twice. In three traces of the warm ESLint command the two collections
checked 8,945,047 and 8,945,046 older blocks when updating addresses. Only 13 blocks in each had any references
to the moving part of the heap, with 64 and 84 references respectively. Four separate Linear probes put the
second walk at a median 66.4 ms per invocation, excluding cleanup after the last clock read.

## Implementation Plan

In src/backend/linear/compactor.ts use the first walk to find a contiguous range that needs no updates.
Record a hit in moved before the mark-bit check, including a target already reached through a root.
Use the normal traversal in src/backend/linear/collector.ts for the two remaining ranges.
Exercise the old owner, the local alias and the independent reference in tests/issue-10191-collect-above-two-gigabytes.test.ts.
Require the alias test to fail when the hit is recorded only on a fresh mark.
Measure the unchanged ESLint npm driver with both compiler variants and all three outputs per build.
Require a repeatable reduction of complete warm calls on both affected targets beyond the unchanged WasmGC control.

## Results

The first walk records the largest interval by byte length in two i32 globals, valid only in the same compaction.
A third global records whether the current older block reached a movable address. This is set before testing
the mark bit, even on a stack overflow. Draining the stack only on such a hit is sufficient because the previous
drain left it empty. The first walk also clears weak caches. The copying collector still walks its full ranges.

On Apple M5 Max, Node 25.7.0 and Bun 1.5.0, use the unmodified
[ESLint driver](https://github.com/js-runtimes/js-runtimes.github.io/blob/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs/eslint.js).
Compile the bundled input with compileProject, target wasi, ir, besideLinear and besideNative enabled,
skipSemanticDiagnostics true, emitWat and performanceReport false, optimize 3. Check identity of the two
Linear outputs. ESLint requires the separate local native backend 5ff2b61893 with four build jobs and prefer fast.
The trial on badb502d0b precedes cleanup of the compiler helpers. Each fresh process runs twice, and both
answers must be 4468 603287762. Rotate the eight programs and reverse every other group. Both WasmGC copies
have the same SHA-256. The native outlier of 1,839 ms is included.

| Second call in ms | Baseline | Trial | Median paired ratio | Faster pairs |
|---|---:|---:|---:|---:|
| Native | 1265.0 | 1211.5 | 0.9685 | 9/10 |
| Linear on Node | 1688.5 | 1599.0 | 0.9544 | 10/10 |
| WasmGC on Node | 1437.5 | 1449.0 | 1.0029 | 4/10 |

Node took 121.5 ms and Bun AOT 83.5 ms. The two changed outputs grew by 144 and 135 bytes.
Dense references may give no gap to skip. The collection still pays to detect them.

The final regression test puts an old owner on either side of a 1980 MiB array and writes through a retained local.
Moving the hit flag behind the mark-bit check breaks both variants in the negative control (8 instead of 27 and 0
instead of 38). Both variants also check that the original field value survived.

With the regular native backend on 64d1b9b756, the untrained Acorn npm self-parse control showed no clear change.
The 16 rotated groups included 128 fresh processes, each checked twice against the reference. Some concurrent
builds may have overlapped the start. In milliseconds per 20 parses including AST traversal, Native went from
170.5 to 171.0 (paired +0.29%), Linear from 203.0 to 204.0 (+0.25%) and the identical WasmGC control from
302.5 to 298.5 (-0.67%). Node took 153.0 ms and Bun AOT 133.0 ms.
