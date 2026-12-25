---
id: 9576
title: "Node's own `net` and `http` in a WASI command, on the sockets of its host"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9511, 9533, 9540]
related: [9405, 9447, 9510]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9576: Node's `net` and `http` over WASI

## Problem

`net` and `http` run on js2's bindings since #9405, between sockets of one program. No program can import them, and nothing
from outside reaches such a server but through a host written for it (#9447).

## Implementation Plan

- `shipped-modules.ts`: `net` and `http`, only for a command: in any other program a server would wait for nobody.
- **The seam** is `bindings/net/outside.js`: `listenOutside(server, makeSocket)`, empty but for a command. There the listening
  sockets of the host go to the servers of the program in the order in which they listen (WASI 0.1 cannot open a port).
- **A connection has two ends** (`net/connection.js`), and an end knows of the other only what it calls: `receive`, `finish`,
  `flush` and so on. The other end is one of the same program, or a socket of the host (`HostSocket`). It writes at once what
  the host takes, as Node does, so that nothing is lost when the program ends.
- `net/readiness.js` waits for all sockets and the next timer in one `poll_oneoff`. js2's agent knows when its next wait is
  over: `__js2wasm_agent_next_timeout()`, beside the entries the timers have.
- `net` brings `cluster`, `dgram` and `child_process` (4,000 lines) only for a program that has the word `cluster`.

Acceptance: a server in a command answers clients of its host as Node does; `net` and `http` between sockets of one program
print what they print in Node. Quality: one implementation of a connection.

## Result

A program with `net` and one with `http` answer the clients of their host as in Node, byte for byte
(`tests/issue-9576-node-net-http-wasi.test.ts`: `node:wasi` with a scripted socket against Node with TCP). The one with `http` has
18 MB and takes 250 s to compile (2026-12-25, four cores), as Node's own `http`, streams and buffers come with it.

Two reviews with fresh context compared about 30 servers with Node and found twelve wrong behaviours, all fixed: a server with
`net` alone ended at once, `unref` and `ref` of a server, answers lost at `process.exit` or when the client sent more, timers
without a reference, connections that came while a server closed, no wait for zero sockets, two busy loops (no descriptor left,
more than 610 sockets), a destroyed socket that stayed open while its client did, a timeout in the middle of a slow download,
and writes to a client that is gone.

## Left open

- The address of a client is unknown (`socket.remoteAddress` is undefined): WASI 0.1 does not tell. `server.address()` is
  what the program asked for, whatever port the host opened. Without a socket from the host a server hears only its own
  program.
- `resetAndDestroy()` ends a connection instead of resetting it: WASI 0.1 has no call for it.
- `net.connect` reaches only servers of the same program.
- A native program gets its sockets from the process that starts it; it cannot open a port.
- WASI 0.3 has sockets with addresses and connections to other machines (#9442).
