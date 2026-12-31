---
id: 10044
title: "Reuse the WASI HTTP server in workerd and measure against Cloudflare's node:http"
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
related: [9576, 9648, 9976]
---

# Reuse the WASI HTTP server in workerd and measure against Cloudflare's node:http

## Implementation Plan

Use the existing Node server, bindings and WASI socket path. Keep a server
instance across requests without sharing payloads or restarting a stopped
command. Compare fresh and persistent Wasm with Cloudflare's node:http
in local workerd using the same application and HTTP client. Check the
answers and actual reuse in tests/dogfood/workerd-node-test.mjs.

## Result

The compact build (1,527,907 bytes) and the build with Node's own HTTP
modules (8,839,699 bytes) have only WASI Preview 1 imports. The module
graph test in `tests/issue-10044-workerd-node-library.test.ts` checks
which library js2 selects. Both builds use the existing socket bindings.
The worker keeps one idle instance and streams known-length bodies.
Closing the listener after each request lets the guest drain its jobs
before the next call without keeping a suspended stack across requests.

In local workerd 1.20261223.1 all four modes matched Node 25.9.0 on all
seven HTTP cases. The WASI modes also returned part of a 16 KiB echo
before the upload finished, served a second request on another instance
in that interval, accepted chunked uploads and rejected 65,537 bytes.
The [example](../../examples/workerd-node/README.md) includes the
reproduction commands and measurements.
