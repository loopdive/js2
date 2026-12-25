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
- **A connection from outside is one between two handles of the program** (`net/connection.js`): the outer one is js2's
  (`Relay`) and passes on what comes and goes. Flow control, ends and errors stay in one place.
- `net/readiness.js` waits for all sockets and the next timer in one `poll_oneoff`. js2's agent knows when its next wait is
  over: `__js2wasm_agent_next_timeout()`, beside the entries the timers have.
- `net` brings `cluster`, `dgram` and `child_process` (4,000 lines) only for a program that has the word `cluster`.

Acceptance: a server in a command answers clients of its host as Node does; `net` and `http` between sockets of one program
print what they print in Node. Quality: no second implementation of a connection.

## Result

RESULT

## Left open

- The address of a client is unknown (`socket.remoteAddress` is undefined): WASI 0.1 does not tell. `server.address()` is
  what the program asked for, whatever port the host opened. Without a socket from the host a server hears only its own
  program.
- `net.connect` reaches only servers of the same program.
- A native program gets its sockets from the process that starts it; it cannot open a port.
- WASI 0.3 has sockets with addresses and connections to other machines (#9442).
