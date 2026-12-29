---
id: 10434
title: "Link the original Node child_process module in WASI commands"
status: done
completed: 2026-12-29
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
related: [9318, 10263, 10429, 10432, 10445]
# The generated inventory mirrors the child_process bindings.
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

## Result

WASI and explicit standalone Node graphs share Node v24.24.0's
`child_process` and the same permission error. The WASI command can
use its existing selfSpawn grant. It cannot grant it to a child.
The host still selects the executable bytes and validates the entry.
Other standalone graphs, including those with private files, keep
their previous module set.

The generator check passed. Against the standalone dependency at
`2190ec81157c`, every Node file, stand-in and public export is
unchanged. Only process setup, the process object from main and the
WASI spawn binding differ. The command image uses the module set
directly. The denial path uses the shared process_wrap implementation.

In the public Node run on 2026-12-28, 667 bundles stopped at an fs
import. All 667 also load child_process in the temporary-directory
helper. On `8a85a4a9` they contain an unresolved child_process call.
On `fca2beaa` all 667 resolve it. These are dependency graph checks.

All 14 tests in the three focused suites passed, including
`tests/issue-10434-child-process.test.ts`. The same compiled WASI
program observes denial without a grant and receives the child's real
status with a grant. The child checks its environment and the refusal
of a further spawn.
