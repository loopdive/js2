---
id: 10642
title: Keep native command functions together for profile training
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9375, 10561, 10633]
assignee: ttraenkler/codex-astra-trained-command
---

## Reproduction

A command with a training callback skips the object cache but still
separates entry, code and data for incremental compilation. Calls
across those boundaries lose optimization opportunities when the
profile is applied.

## Implementation

Pass the build options directly to the existing layout selection.
Request a whole module during training, keeping the size check and
its split for large programs. Preserve ordinary command partitioning
and the treatment of custom entry points.

## Verification

The training callback sees both code and data in one input. A failed
training run preserves the last executable and leaves the object cache
untouched. The ordinary driver still emits the separate data input.
The cleanup test selects the driver that overlaps compilation of the
runtime with a cache read. All 84 tests across 12 files passed.

In 16 paired runs of a full parser and tree walk with separate training
inputs, median native time with training fell from 141 to 116 ms.
The executable grew from 3.90 to 4.64 MB. Without training, all three
targets matched their previous outputs byte for byte.
