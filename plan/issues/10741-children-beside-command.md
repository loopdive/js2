---
id: 10741
title: "child_process: spawn and fork run beside a WASI command"
status: in-progress
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10434, 10445, 9576]
# The generated inventory holds the bindings of child_process.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# child_process: spawn and fork run beside a WASI command

A command whose host grants `selfSpawn` can start itself with `spawnSync` (#10445). `spawn`, `fork`, `exec` and
`execFile` refuse. 427 of the files in Node's `test/parallel` (commit 5ce7963b998f) call one of these, 181 of them with
the test's own file; counted with grep on 2026-12-31.

## Implementation Plan

- **Streams of a child are descriptors of the command.** The host gives numbers for the pipes, and the calls the library
  uses for sockets (`fd_read`, `fd_write`, `sock_shutdown`, `fd_close`, `poll_oneoff`) work on them. So the guest reuses
  its stream for host sockets (`net/host-stream.js`, split from `net/outside.js`), and needs no second event loop.
- **The processes live on a thread of the host** (`src/run/child-broker.ts`), since the thread of the command waits
  inside WASI and never returns to its event loop. `src/run/child-streams.ts` is the side of the command.
- **The grant stays as it is**: the command itself, by its own bytes, name and entry. A child gets no folders and no
  grant. `kill` reaches only own children.
- **fork**: the child gets the descriptor of the channel under the same number, and `wasi/process/channel.js` connects it
  as Node does at start.
- `process_wrap` and `spawn_sync` lose what they shared by copy: both ask `process/children`, which refuses without a
  host.
- Quality: one module per side, no second way to wait, no copy of the stream class.

## Acceptance Criteria

- A program with `spawn`, `fork`, messages, `kill` and exit codes prints the same as in Node.
- Requests for anything but the command itself, unknown streams or foreign processes are refused.
- Existing tests of `selfSpawn`, `net` and `http` on WASI stay green.

## Limits

- No handles over the channel, no `cluster` across processes, no shell, no other working directory, user or group.
- Streams of a child can be pipes, nothing, or the first three descriptors of the command.
