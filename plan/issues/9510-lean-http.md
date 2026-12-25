---
id: 9510
title: "A lean `http` with Node's functions, for servers that answer faster than Node"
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
area: runtime
language_feature: n/a
goal: platform
depends_on: [9405, 9452]
related: [9478, 9468, 8948, 9441]
origin: "Project lead, 2026-12-25: make the compiled HTTP server faster than Node; a lean http of our own with Node's API may stand in for Node's original"
---

# #9510 — A lean `http` with Node's functions, for servers that answer faster than Node

## Problem

A server compiled with Node's original `http` needs 0.68 ms for a request over the
network, Node 0.06 ms (#9478). Most of it goes to streams, sockets, async hooks and
property lookups that a plain server does not need. No single change to the compiler
closes a factor of 11.

## Implementation Plan

**Decision** (project lead, 2026-12-25): js2 may have its own lean `http` with Node's
functions. Rare parts (an upgrade, trailers) stay with Node's original.

**Where**: `scripts/node-lib/runtime/lean/`, beside js2's other parts of Node. One
file for each concern: the head of a request (`head.js`), a connection, the request,
the response, events, jobs, errors, bytes.

**Reused**: the strict parser of #9405 (`bindings/http/messages.js`) reads whatever is
wrong, rare or incomplete. `head.js` reads only the usual head, in one go, and refuses
nothing itself, so there is one place that says what is valid.

**For the compiler**: constructor functions that assign all fields, so that a request,
a response and a connection become structs (#8948). Nothing may throw or yield one of
them, or hand it on in a list of arguments. The listeners of a server are apart from
those of requests and connections (`makeEmitter`): for the compiler, each listener of
one class of emitters gets the values of all its events, also those of unknown origin.

**Acceptance**: the same bytes to Node and to this module give the same bytes back,
for right and wrong requests and for what programs do with both objects.

## Result

`tests/issue-9510-lean-http.test.ts` sends 67 connections' bytes and runs 42 programs.
All answers are those of Node 24.24, which are recorded: Node 25 sends other chunks and
allows more headers. The first version compared with Node in the same process, where
both servers shared the variable that `/seen` answers; recording showed two differences
it had hidden (when a request ends, and that a loop that ends early keeps the connection).

A trial, which is not part of this change, compiled it with the example's server into
one native program: PR 9300 (native programs) and PR 9319 (a collector on linear
memory), with a host of 100 lines in C. 2026-12-25, `GET /products`, one core for the
server, a cloud machine with 4 cores, median of five:

| | Node 24.24.0 | this, native |
| --- | --- | --- |
| Requests per second, 64 connections | 52,000 | 91,000 |
| Time per request, one connection | 39 µs | 39 µs |
| CPU time per request, 64 connections | 18.9 µs | 11.0 µs |
| CPU time per request, one connection | 26 µs | 23 µs |

A C program that only reads and writes a fixed answer reaches 187,000 requests per
second on the same machine; that is the limit of the operating system's calls.

## What is missing here

A program that uses one of these needs Node's original:

- on the module: `request`, `get`, `Agent`, `globalAgent`, `ClientRequest`,
  `OutgoingMessage`, `isValidHeaderName`, `isValidHeaderValue`, `validateHeaderName`,
  `validateHeaderValue`, `setMaxIdleHTTPParsers`, `setGlobalProxyFromEnv`,
  `WebSocket`, `CloseEvent`, `MessageEvent`;
- events of the server: `upgrade`, `connect`, `connection`, `clientError`,
  `checkContinue`, `checkExpectation`, `dropRequest`;
- on a server: `ref`, `unref`, `getConnections`, `maxConnections`, `listen` on a path
  or a handle, and errors of `listen`;
- on requests: everything of `stream.Readable` but `on("data")`, `on("end")`,
  `pause`, `resume`, `isPaused`, `setEncoding` (UTF-8 and Latin-1), `destroy` and
  `for await`, so also `pipe` and `read`; and `headersDistinct`, `trailers`,
  `rawTrailers`, `trailersDistinct`, `signal`, `setTimeout`;
- on responses: `addTrailers`, `writeEarlyHints`, `writeProcessing`,
  `writeInformation`, `writeHeader`, `getRawHeaderNames`, `assignSocket`,
  `detachSocket`, `cork`, `uncork`, `setTimeout`, `strictContentLength`,
  `writableNeedDrain` and the other `writable…` numbers, and `stream.pipe(response)`;
- on all of them: `eventNames`, `rawListeners`, `prependListener`,
  `prependOnceListener`, `setMaxListeners`, `getMaxListeners`, and `instanceof` with a
  class of `stream`, `events` or `net`.

Known difference: what one program writes in several turns of the job queue can come
in other chunks than from Node. The body is the same. After a `for await` over the body
that ends early, the request's `close` comes before the program goes on, in Node after.

## Left open

- Choosing it: when a program imports `node:http`, the compiler takes this module only
  if everything the program uses is here. That belongs to the shipped modules (#9468).
