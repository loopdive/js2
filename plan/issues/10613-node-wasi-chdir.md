---
id: 10613
title: "Honor the active WASI working directory for Node files and child commands"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9511, 10609]
---

# Honor the active WASI working directory

## Implementation Plan

- Keep a single directory in the command library. Update it after a successful
  directory lookup in entry.js and during process/environment.js startup.
  A saved reference to process.cwd must keep observing changes.
- In wasi/bindings/fs/links.js, anchor relative operation paths before resolving
  symlinks and parent components. Preserve the target text of symlink calls,
  error arguments and preopen boundaries. Test both operands of rename.
- In spawn_sync.js, pass the active directory to the shared launch exchange
  when a script or eval child inherits its parent's directory. Preserve the
  root launch contract and explicit overrides.
- Compare native Node with WasmGC and linear using temporary directories.
  Exercise failed changes, symlink traversal, relative reads and writes,
  and child processes. Check the original Node chdir tests separately.
