---
id: 10867
title: "MessageChannel, MessagePort and MessageEvent as globals"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9351, 9703, 10123, 10856]
layer-budget-allow-built-ins:
  count: 250
  reason: "2027-01-01: the ports of the HTML Standard, which the library lacked. Only the inner part of Node's own could be reused, and that is C++."
---

# MessageChannel, MessagePort and MessageEvent as globals

Of the 129 globals of Node 24, 20 are missing (measured 2027-01-01 on main 1f04a92fd0). `MessageChannel` is the one that
packages ask for: React's scheduler takes it where `setImmediate` is absent, and others clone values or yield with it.

## Implementation Plan

Node's `lib/internal/worker/io.js` only names its ports; they are made in C++, and their messages too. So the ports are
written once in js2's own web library, on the events, clones and timers it has.

| Place | What |
| --- | --- |
| `src/stdlib/web/message-port.ts` | `MessageEvent`, `MessagePort`, `MessageChannel`. Each message comes in a turn of its own (`setImmediate`). |
| `src/stdlib/web/event-handler.ts` | What `onabort` did by itself, now shared with `onmessage` and `onmessageerror`. |
| `src/stdlib/web/structured-clone.ts` | `cloneGiving`: the clone for `structuredClone` and for messages, with the objects that move. |
| `src/stdlib/web/cloneable.ts` | `MOVE`: an object that has no clone but can move. The clone does not know ports. |

Acceptance: the same program answers the same in Node 24, Node 25 and js2; a program that names none of the three stays
as it is.

## Result

A program that only mentions `MessageChannel` beside `setImmediate`, as React's scheduler does, grows from 286 KB to
1,048 KB (quick build, without wasm-opt), nearly all of it for the structured clone. It would have been 1,540 KB: the clone looked up the
class of a view by a name that only the running program knew, which kept every built-in. It names them now, so
`structuredClone` alone went from 1,354 KB to 917 KB too.

`tests/issue-10867-message-channel.test.ts` runs 22 cases in Node and in js2: order against promises and `setImmediate`,
closing, ports that are given away with waiting messages, moved buffers, `on`/`once`/`off`, and the errors.

Different from Node, on purpose: a port with a listener does not keep the program running. Only the program itself could
still send it something, and by then nothing of it runs. Node waits forever there.

Not done:

- `MessageChannel` from `node:worker_threads`, and ports in messages between threads. PR 10305 rebuilds that place, so it
  waits for it.
- A `SharedArrayBuffer` in a message is refused, as in js2's `structuredClone`.
- `BroadcastChannel`, `receiveMessageOnPort`, and the rest of Node's own event methods (`emit`, `listenerCount`).
