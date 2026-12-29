---
id: 10324
title: "Link the original llhttp reactor into the Node WASI server and measure workerd parallelism"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: platform
related: [10241, 10310]
---

# Link the original llhttp reactor into the Node WASI server

## Implementation Plan

- Share the compiler's existing engine linker for scalar Wasm functions.
  Let an internal WASI binding call a statically compiled C reactor in the
  same module, over the same linear memory as the program's WASI buffers.
- Use the pinned C files and the existing callbacks. Keep the two-module
  variant as a reference. Verify instance reuse and a request without
  the parser descriptor. Keep the optional text engine isolated.
- Compare scalar and SIMD transfers on identical payloads, with Node and
  the previous workerd modes. Exercise independent requests across worker
  threads. Check every response, including concurrent uploads.

## Result

The [workerd example](../../examples/workerd-node/README.md) now offers a
single command containing Node's HTTP library and js2-compiled llhttp.
The linker reuses the existing numeric code copier, matches imports to
the command and gives optional QuickJS code private memory. The example
needs no QuickJS after the upstream merge. It has a single memory, where
the parser reads the WASI buffer. Only trusted, table-free C libraries with
compatible memory layout and a single reactor entry point are supported.

Both parser interfaces matched Clang on 741 inputs each. The two combined
builds produced callback records in the server's own memory. All seven
workerd modes passed the Node comparison, with additional streaming and
concurrency checks. The six regression suites passed 43 tests.

The [latency and throughput measurements](../../examples/workerd-node/README.md#local-http-latency)
cover 9,600 sequential requests, 12,544 concurrent requests and a separate
6,400-request control for reuse. Direct calls and SIMD gave no repeatable
latency gain. Increasing idle capacity helped the single-threaded server.
With eight idle slots, workerd threads improved median throughput by 89%.
Native Node remained faster.
