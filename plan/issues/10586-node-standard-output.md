---
id: 10586
title: "Run Node output streams on the standalone test runner"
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
related: [9626, 10575, 10580]
---

# Node output streams in the standalone test runner

## Implementation Plan

- Use the existing WASI stream factories with Node's own SyncWriteStream
  and Writable in the test runner. Send writes through the same file
  descriptor operations as fs.writeSync and fs.writevSync.
- Capture the bytes of each write separately from the launcher verdict.
  Preserve the output channel, byte offsets and ordering. Leave unsupported
  operations visible even if the caller catches their errors.
- Compare native and compiled output with binary data, partial UTF-8,
  callbacks, errors, and unmodified upstream tests. Recheck the package
  map test to identify any remaining issues behind its first output call.
