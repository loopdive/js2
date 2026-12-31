---
id: 10759
title: "child_process: spawnSync over the streams of a child"
status: in-progress
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: easy
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10445, 10741]
# The generated inventory holds the bindings of child_process.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# child_process: spawnSync over the streams of a child

`spawnSync`, `execFileSync` and `execSync` of a WASI command (#10445) take only three pipes without input, 30 seconds and
1 MiB, and refuse the rest: `input`, `stdio: "inherit"`, more descriptors. The host has a way of its own for them, beside
that of `spawn` (#10741).

## Implementation Plan

- **One way to start a child.** The host loses `spawnSync`, its limits and the frames of its answer
  (`src/run/command-port.ts`); each child has streams.
- **The guest waits itself**: `wasi/bindings/process/synchronous.js` is `SyncProcessRunner` of `src/spawn_sync.cc`:
  input, captured output, `timeout`, `maxBuffer`, `killSignal`.
- `net/readiness.js` gets a wait for some streams alone, by the same call as its turns. Reading and writing a descriptor
  once moves out of `net/host-stream.js` to `net/transfer.js`, for both.
- `startChild` and `runChild` start by one function.

## Acceptance Criteria

- A program with input, inherited and captured output, `timeout`, `killSignal` and `maxBuffer` prints the same as in Node.
- The grant is the same: tests of refused requests stay green.
- The host has less code than before.
