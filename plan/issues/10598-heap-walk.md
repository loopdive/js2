---
id: 10598
title: Visit live references and find the next linear heap block in one dispatch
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
related: [9441, 10157, 10191]
assignee: "ttraenkler/codex-astra-heap-walk"
---

## Problem

The collector visits older blocks to find references to younger ones. It used to dispatch twice on each block type,
once for tracing and once for size, and to write back unchanged fields. In an instrumented Linear build of the npm
Acorn workload, four collections inside the second call start behind 29,280,784 bytes each. Only 9,368 bytes
per collection survive from the younger region. This makes the work of scanning older blocks particularly visible.

## Implementation Plan

In src/backend/linear/collector.ts combine the type switches in the tracing walk. Reuse the same size calculation
when copying or compacting a block without tracing it. Share one slot visitor between records and sequences.
The low word is the whole address of a typed reference or the payload of a tagged value. Only a payload higher
than the start of the region can refer to a moving block. An empty sequence just before the region may have an
address exactly equal to the start. Keep the existing tag check for every possible move and the cache handling,
root walk, collection thresholds and header layout unchanged.

Test both copying and compaction with a bounded heap. Compare all three targets built together per revision on
the upstream npm programs, checking answers, sizes and rotating paired runs. WasmGC should stay byte-identical.

## Results

The two fixed-heap tests keep tagged and typed references across repeated collections with six and
twelve MiB. All 92 tests in seven collector and memory test files passed. TypeScript 7 passed.

On Apple M5 Max, main 3700aada43, Node 25.7.0, Bun AOT 1.5.0, upstream js-runtimes benchmark
3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06, each warm invocation runs Acorn 8.19.2 twenty times
and walks the ASTs. Both answers checked in every process. All three js2 targets built together per
revision with O3 and no PGO. Paired median wall times relative to main, with alternating order.

| Series | Pairs | Linear | Linear control | Native | Native control |
|---|---:|---:|---:|---:|---:|
| Initial | 10 | 0.929 | 0.971 | 0.994 | 1.021 |
| Four builds and control | 8 | 0.921 | 0.956 | 1.008 | 1.016 |

Linear won 17 of 18 pairs. Controls are byte-identical copies of main. Background loads varied.
There is no established Native improvement. WasmGC is byte-identical. In the first series the
medians in ms were Linear 289 to 264.5, Native 256 to 245, WasmGC 424.5 to 401.5,
Node 182.5 and Bun 155. The paired Native time was 1.664 times Bun's.

Linear grew from 2,592,037 to 2,601,484 bytes and Native from 4,112,432 to 4,146,352.
The ARM64 visitor grew from 2,488 to 8,774 disassembly lines with an unchanged 80-byte frame.
A trial grouping adjacent references shrank it to 419 lines but ran at 0.957 on Linear against
the 0.956 control. An array-only guard reached 0.973 in ten pairs with 0.989 control.
Neither variant improved the native result. Keep the shared field guard with one block dispatch.
