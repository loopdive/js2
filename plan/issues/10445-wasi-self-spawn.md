---
id: 10445
title: "Let a WASI command run another instance of itself with spawnSync"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10123, 10263, 10434, 10440]
# The generated inventory records the WASI binding and environment setup.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# WASI command subprocesses

Node's test-process-exit-code-validation.js starts its own entry with
different arguments. Its children can already run when started separately.
The parent needs process.execPath and a real process boundary.

## Implementation Plan

- Offer the embedder an explicit capability for the exact command bytes
  supplied to runCommand. No shell, host command selection or additional
  file permissions. Keep the existing WASI imports and thread host.
- Keep the original child_process implementation and its option checks.
  Implement the synchronous binding over a private WASI descriptor. Pass
  only guest arguments and environment to the child module. Return its
  exit status and captured bytes.
- Compare parent and child with Node and test denial without permission,
  other paths, isolated environments and state. Check the original Node
  validation bundle with the pending independent module and resolver PRs.

## Result

The runner lends the root command a descriptor only when given an
absolute selfSpawn name and entry. The host checks both on every call.
It starts the same bytes with a fresh WASI instance, no inherited
directories and no further grant. The existing thread host and root
shutdown code serve both processes. Each command now updates its own
import table in place.

The runner tests cover the grant, binary streams, denial and arguments.
Three alternating Node v24.24.0 runs of a minimal command without a grant
gave median startup times of 47 microseconds before and 35 after
(median of 27 batches of 200 per process, then median of three processes).
This is a local startup measurement only.

The module inventory is unchanged. With the pending child_process,
CommonJS return and exitCode changes, the original Node test still stops
at the strict delete diagnostic. js2 prints `of object` where V8 prints
`of #<process>`. A separate diagnostic copy accepting either suffix ran
all 34 children. Their argument tails and statuses matched the original
under Node v24.24.0. This does not count as a pass of the original file.
