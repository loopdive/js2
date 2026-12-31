---
id: 10683
title: "Run Node's own `http2` in WASI commands"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9576, 9717]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #10683: `http2`

## Problem

`import http2 from "node:http2"` was refused. Node's files in `lib/internal/http2/` are JavaScript, but they stand on the
C library nghttp2 and on a binding of 3,300 lines of C++.

## Implementation Plan

- `src/stdlib/http2-protocol/` speaks HTTP/2 (RFC 9113) and HPACK (RFC 7541) in the place of nghttp2: one end of a
  connection that gets bytes and gives bytes. It knows nothing of Node. It judges what the other end does as nghttp2
  does, with its numbers of errors, its limits and the order in which it sends.
  - `connection.ts` has what both directions know; `receiver.ts` cuts what comes into frames, and one file each knows
    DATA, SETTINGS, headers and the small frames; `sender.ts` sends.
  - `header-table.ts`, `header-reader.ts`, `header-writer.ts` and `huffman.ts` are HPACK; `message-rules.ts` says which
    headers a message may have.
- `scripts/node-lib/runtime/bindings/http2/` is Node's binding on it: `session.js` and `stream.js` with the members that
  `lib/internal/http2/core.js` calls, `incoming.js` and `outgoing.js` between them and the protocol, `settings.js`,
  `constants.js` and `errors.js` for the arrays, numbers and texts.
- Node lets the protocol read a socket by itself. `net/stream-base.js` (`StreamBase`) takes over what
  `net/connection.js` had for that and gains `consume`; `http_parser.js` uses it as Node does, and so do `js_stream.js`
  (a connection over any `Duplex`), `stream_pipe.js` and `fs/file-handle.js` (`respondWithFile`).
- `callback_scope.js` is how the system calls a program: the queues of `nextTick` and of promises run after each
  callback that comes from the system, and never while the program is on the stack. An error in one stops what called it.
  `timers.js` had a part of it.

## Acceptance criteria

- Node's own `test-http2-*` files behave as in Node.
- The protocol and Node's nghttp2 understand each other in both directions, with many streams at once, large bodies,
  headers over several frames, and padding.
- `http`, `net` and `fs` answer as before.

## Result

`tests/issue-10683-node-http2.test.ts` holds the second point and compares a WASI program with Node: files, pushes,
trailers, resets, settings, pings, GOAWAY, streams of the program as connections, and listeners that throw, destroy and
queue. The last one also covers `http`: the bytes behind an upgrade, and a request whose listener throws.

`http` calls the program with the stores of the request, not of the connection (`tests/issue-9405-…`): on main, requests
that share a connection of an `Agent` all saw the store of the first.

## Left open

- TLS, and with it `createSecureServer` and `https:` addresses.
- `PerformanceObserver` hears nothing of `http2`.
- The order in which streams take turns is their age; the `priority` header does not change it.
- How much memory a session counts for its streams is an estimate, so `maxSessionMemory` cuts in at another point.
