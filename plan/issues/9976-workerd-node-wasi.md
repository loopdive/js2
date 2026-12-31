---
id: 9976
title: "Run a Node HTTP server on Cloudflare workerd through WASI sockets"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: platform
related: [8915, 9576, 9648]
---

# Run a Node HTTP server on Cloudflare workerd through WASI sockets

## Problem

The existing Cloudflare example passes JSON to a command on stdin. Can a
program that calls `node:http`'s `listen()` run unchanged in workerd?

## Implementation Plan

- Compile the server as an IR WASI command. Keep Fetch and the WASI socket
  adapter separate from the Node program.
- Give each request a fresh instance, a listening descriptor and one client.
  Send a bounded HTTP/1.0 request and collect the reply until close.
- Check the module's imports and compare HTTP status, media type and bytes
  with the same source running under Node. Cover binary data, a missing
  route, separate concurrent requests and the input limit.

## Result

The unoptimized module imports only WASI Preview 1. Local workerd 2026-12-23
and Node 24.4.1 matched on all six requests in `tests/dogfood/workerd-node-test.mjs`,
including an echo of 65,536 bytes. The two concurrent payloads stayed separate
and 65,537 bytes returned 413. The scheduler needs short monotonic sleeps
between socket events, so the adapter advances a bounded virtual clock.

The server uses js2's compact HTTP implementation. This covers the example's
routes and response types, with no change to the compiler. See
[the example](../../examples/workerd-node/README.md) for reproduction and limits.
