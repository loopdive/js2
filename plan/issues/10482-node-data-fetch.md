---
id: 10482
title: "Supply fetch for data URLs, Blob URLs and command-local HTTP in Node"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
layer-budget-allow-built-ins:
  count: 310
  reason: "2027-01-01: Request and Response lack a transport. The three protocols share byte decoding, cancellation and response construction. Removing existing APIs would break callers."
sprint: current
related: [9351, 9832, 10402, 10480]
---

# Node fetch in a WASI command

A WASI project built with platform node from Node v24.24.0 test/common/index.js
fails while reading the global fetch. The test runner defines a lazy wrapper
for undici. The shipped realm has Request and Response but no fetch.

## Implementation Plan

- Add a demand-loaded part to compiler/web-library.ts and the realm generator.
  Reuse Request validation, signal handling, Headers, Body, URL escape and
  base64 decoding. Keep the decode step byte-exact for arbitrary octets.
- Build a basic Response with immutable headers. Share response metadata
  with clones. Preserve ordinary constructed responses and page globals.
- Compare the command output with Node for data URLs, malformed inputs,
  aborts, and cloning. Check both memory models. Reuse the sockets of a
  server in the same command for the upstream Node fetch test.
- Check size and output with and without fetch, rerun the original Node
  Buffer file and verify that no new imports are needed for transport.
- Run the untouched parallel/test-fetch.mjs directly. Let resolveProject
  use an explicit resolve.projectRoot for shared helpers. Check both memory
  models, canonical paths, rejected roots and the default project boundary.
- Extend scheme fetch to Node object URLs. Use the existing per-loader
  registry and Node Blob classes. Compare range requests, media types,
  revocation during a request and errors with the pinned Node version.

## Result

The generator takes internal/data_url and internal/mime from Node v24.24.0.
They share intrinsic capture with the existing Node loader. The web library
supplies UTF-8 and base64 in the guest. The latter uses the same decoder as
atob, with a byte destination. The processor loads on the first data URL.
Page fetch stays with the page.

Programs using object URLs take the URL, URLSearchParams, Blob and File
constructors from Node's own modules. Both global and imported APIs use
the registry from issue 10363. Fetch resolves the registration before
yielding, then reads the selected range from the existing handle one
chunk at a time. This keeps a pending request readable across revocation.
Node 24.24.0 and 25.9.0 agree on the tested suffix, clipped and malformed
ranges, including the rejection of a positive start with no end.

The original test/parallel/test-fetch-mock.js reports one passing test
and no skips on both memory models. The larger test-blob.js needs
--expose-internals in Node. Its WASI build stops at the first MessageChannel
constructor. The focused SVG check covers the fetch portion separately.

When the program imports node:http or node:net and uses fetch, a private
ES module binding connects fetch to the existing guest HTTP client.
Start only the libraries fetch depends on. Repeating unrelated startup
code had made console.log call itself in a top-level await program.
The client uses the same socket registry as the server. It buffers
uploads and streams replies. There is no external network, TLS, response
decompression or integrity verification. Only loopback HTTP within the
same command is supported. This is a subset of Node's fetch API.

Node's test/common/index.mjs reads os.totalmem() before any assertions.
The command runner accepts an explicit totalMemory byte count and passes
it to child commands. The guest consumes the reserved WASI environment
entry before exposing process.env.

The compiler now reuses slots in oversized frames even for quick WASI
builds, before applying the existing reference storage pass. With the
unchanged Node Buffer test and common/index.js, V8 on arm64 had aborted
while compiling one startup function. Liftoff reported the following
values under Node 25.9.0. The first run preceded a helper extraction.

| Quick build | Local slots | Liftoff code bytes | Outcome |
| --- | ---: | ---: | --- |
| Fetch only | 24,623 | 119,453,868 | V8 abort |
| Reference storage | 24,044 | 117,078,452 | V8 abort |
| Reuse then reference storage | 281 | 6,575,832 | First assertion reached |

With the seven compiler files of issue 10480 added, the unchanged
parallel/test-buffer-alloc.js exits 0 as a WASI project under Node
24.24.0 and 25.9.0. Without those changes its first assertion still
reports Invalid index. These are local results for one test.

Both Wasm memory models matched native Node for the HTTP probe, including
POST, HEAD, duplicate cookies, cloning, and three redirect modes. Only
wasi_snapshot_preview1 imports were present. The HTTP, data URL and
self-spawn suites passed 14 tests. The earlier 80 tests across seven
suites include the data URL suite. No Test262 run.

For a nested entry, resolve.projectRoot supplies the tsconfig directory
and virtual root of the guest. The resolver checks the canonical entry
against that root before following imports. This leaves the implicit
boundary unchanged and mounts no host directories. Project options now
live beside the resolver. Both backends share one native path comparison.

The original Node v24.24.0 test/parallel/test-fetch.mjs runs directly
from the pinned checkout. Its sibling common/ stays in the project. The
test harness imports js2:threads and js2:shared-bytes as well as WASI.
The host provides totalmem() explicitly. Without this input the command
fails at the os.totalmem() read. The earlier one-import entry and a control
copy which logged `200 Hello world` after server.close() were used during
diagnosis only. These are local results, separate from the public benchmark.

```js
const projectRoot = resolve(CHECKOUT, "test");
const file = "parallel/test-fetch.mjs";
const result = await compileProject(resolve(projectRoot, file), {
  resolve: { projectRoot },
  platform: "node", target: "wasi", environment: "wasi",
  prefer: "quick-build", ir: true, emitWat: false,
  skipSemanticDiagnostics: true, performanceReport: false,
});
if (!result.success) throw Error(JSON.stringify(result.errors));
const status = runCommand(result.binary, { args: ["/" + file], env: {}, totalMemory: totalmem() });
```

For linear memory set target to `"linear"` and keep environment at `"wasi"`.

Both modules per row exited 0 on Node 24.24.0 and 25.9.0. The Buffer
row uses the seven additional compiler files from issue 10480.

| Direct entry in test/parallel | WasmGC bytes | Linear bytes |
| --- | ---: | ---: |
| test-fetch.mjs | 20,893,458 | 32,874,835 |
| test-buffer-alloc.js with 10480 | 33,844,786 | 47,945,213 |

The four project resolution suites passed 121 tests. Type checking,
formatting, lint, compiler boundary inventory and scoped budgets passed.
The repository-wide boundary graph remains incomplete.

The generator shares writeGenerated. The stand-in digest now lives in a
comment, keeping a test-only export out of the compiler. The shared diff
reader accepts the 3.26 MB generated file from HEAD. Its old 1 MiB buffer
made the shrinking file look newly added (2,151 lines before, 2,149 after).
