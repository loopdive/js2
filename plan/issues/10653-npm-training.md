---
id: 10653
title: Train native npm probes on a separate input batch
status: done
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: feature
area: benchmarks
goal: performance
related: [10405, 10549, 10576]
---

## Problem

The native-only benchmark used to emit both Wasm targets. LLVM profile
training also needs inputs separate from the timed batch. Different seed
numbers can produce the same strings.

## Implementation and verification

A focused native run now compiles only the linear module. The ordinary
three-target report still shares one preparation. The native driver shares
its Node batch checksum with training. The optional profile run checks both
returns against Node and compares all 32 training inputs with the entire
calibrated sample. A collision, missing input generator or mismatch fails
the measurement. Partial report output is excluded from training.

Run the following command twice, once without the last two arguments.

```sh
node --import tsx scripts/generate-npm-compat-report.mjs --only clsx --no-write --perf-only --lane native-dynamic --native-train-seed 42
```

The report separates native build and training time, executable size,
cold start and warm throughput. The npm TypeScript probe still measures
transpileModule. The checker and emit workload is a separate benchmark.

All 19 tests passed across the training, shared-target, timing and refresh
suites. Cases include a late input collision, rejection of duplicate flags,
a failed training checksum, and preserving the native label on setup failure.
