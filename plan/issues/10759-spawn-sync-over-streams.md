---
id: 10759
title: "child_process: spawnSync over the streams of a child"
status: done
completed: 2026-12-31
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
# 2026-12-31: the generated inventory holds the bindings of child_process.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# child_process: spawnSync over the streams of a child

`spawnSync` and `execFileSync` of a WASI command (#10445) take only three pipes without input, 30 seconds and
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

## Result

- `spawnSync` and `execFileSync` take `input`, `stdio`, `timeout`, `killSignal` and `maxBuffer` without the limits of
  before. The compiled program of `tests/issue-10741-child-process-program.test.ts` prints the same as in Node 24.22.3.
- As in Node, input that the child leaves is `EPIPE` (the thread with the processes tells it with the end of the child),
  and `maxBuffer` is for all streams together.
- The host has 50 lines less (`src/run/command-port.ts`); guest: `process/synchronous.js`, `net/transfer.js`.

## Limits

- As for `spawn` (#10741): no shell and so no `execSync`, no descriptors above 2, no other working directory.
