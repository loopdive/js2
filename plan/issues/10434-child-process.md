---
id: 10434
title: "Link the original Node child_process module in WASI commands"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9318, 10263, 10429, 10432]
# 2026-12-29: regenerating the pinned library adds 13 lines for child_process and spawn_sync.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Link the original Node child_process module in WASI commands

The bundled Node v24.24.0 test `parallel/test-buffer-slice.js` starts
by importing the helper for temporary files. Its require of
`child_process` fails before it can use a Buffer. No subprocess is
needed for this test.

## Implementation Plan

- Inspect the module and its bindings in the pinned library. Make the
  original source available through `shippedModule` for WASI commands.
  Regenerate the module inventory using `scripts/build-node-library.mts`.
- Compare exports and argument errors with Node. Preserve explicit
  unsupported operations when a call would need a host process.
- Check the existing standalone boundary and the generated inventory.
  Rerun the bundled test with both prerequisite fixes and report the
  actual result. Measure the effect on unrelated commands.

## Integration results on 2026-12-29

The generated library check passed. Only Node's two child process files
changed content. The new entries are the exports and the existing
`spawn_sync` binding. The library texts for path, buffer, fs, http and
process were byte-identical with and without the change at `f05b051120`.

With #10429 and #10432, the bundled Node v24.24.0 test compiled to
12,020,023 bytes and got through the three imports. It then failed
on the CommonJS wrapper's `__dirname`. There is no host spawn support.
The separate standalone policy in #10263 must preserve the WASI import
when the two changes are combined.
