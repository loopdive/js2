---
id: 10600
title: Avoid a redundant Object.keys audit triggered by the generated value bridge
status: done
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: bugfix
area: ir
sprint: current
goal: performance
related: [7164, 10233, 10577]
assignee: "ttraenkler/codex-astra-split-sweep"
---

## Problem

The merge group for PR 10330 reported one failing row, growWithinCapacity with self, and 619.3 seconds
in the marker leak file. PR 10325 reported the same row at 606.3 seconds. The gate records names only.
The first row waits for a single build of the whole matrix with a 600-second limit. A timeout is likely.

## Implementation Plan

First measure one build per growth setup in tests/equivalence/issue-7164-marker-leaks.test.ts, compare
all 333 results with Node and ensure the test IDs and order are identical. Investigate the cost of the
compiler on the original input. Restore the original single module if a compiler fix recovers its speed.

In a profile of 74 rows on main, objectStaticUse accounts for 1,869 of 4,684 samples. Only the generated
value bridge uses Object.keys. In src/ir/analysis/object-flow/whole-program.ts use the existing bridge
predicate to exclude its own Object.keys from candidate selection. Do not remove files from the actual
analysis. Only a successful audit proves stability. In tests/issue-10233-one-analysis-per-program.test.ts
check a computed read with and without a program use, including a getter installed through an alias.

## Result

The split into nine modules took 68.2 s, three took 68.5 s. The original matrix with the compiler
change passed 333/333 in 22.32 s, so the split was dropped. The V8 lane measured the same matrix on
unmodified 3700aada43 at 276.5 s and with this fix plus four pending IR changes at 20.85 s. These
are separate local runs, not paired. The original unmerged 8551554493 took 23.94 s.

In four alternating fresh-process pairs compiling the first 74 rows on 3700aada43 with Node 25.7,
median wall time fell from 8.00 to 4.84 s and process CPU from 12.07 to 8.53 s. All eight Wasm
outputs had SHA256 517f2f6560f3a7826789207ab9c57434762fef11a5809370306275d3f7327967.
No time limit, test ID, baseline or gate changed. The unrelated dynamic call through an alias to
defineProperty is unsupported by the host bridge both before and after this change.
