---
id: 10645
title: Calibrate static branch weights for native programs
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: performance
area: native
goal: performance
related: [10126, 9460, 9375]
assignee: ttraenkler/codex-astra-native-branch-costs
---

## Implementation Plan

Use one shared definition for the two directions of an LLVM branch hint.
Choose the strength of the preference at the target. Preserve the hint
directions, unhinted branches and the WebAssembly optimizer's metadata.
Check complete programs on the same inputs before and after the change.

## Acceptance

- Both directions favor the same side as before. Branches without a hint
  remain unweighted.
- The native target uses a moderate preference across programs. There is no
  training step or additional input at build time.
- The WebAssembly optimizer retains its existing weights.

## Verification

The native hint test checks both definitions and the branches that use
them. It also checks the same module without direction hints and runs the
native program. The command tests cover split builds and object reuse.

The common guard favoring the second successor sometimes takes the
other path. Use a single rounded preference so those paths can stay near
their callers. A local comparison of eight complete programs against
7c947d443a lowered the median for each program on both calls. Both
results in every process matched the reference. Rebuilding two programs
from a common preparation reproduced all three outputs for each.
