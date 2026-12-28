---
id: 10363
title: "Run Node’s Blob and File over an immutable byte store"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9468, 9087, 9511, 9351]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node Blob and File

On 28 December 2026, at `f3c508b4d7ff10`, both constructors from
`node:buffer` stopped at `js2 does not provide internal/blob.Blob`.
The URL class also lacked its object URL methods. The existing Web API
classes have a different backing store and cannot supply Node’s internal
handles, stream readers or File prototype.

## Implementation Plan

- Compile Node's original `internal/blob` and `internal/file` when needed.
  Keep the small predicate for programs that cannot construct a Blob.
- Implement the native binding for immutable byte parts, nested slices,
  independent readers and concatenation. Reuse Node's original Web Streams
  and text codecs, including the byte-copy operation for BYOB readers.
- Ship Node's `stream/consumers` module, which constructs its output with
  the same Blob handles even when the program never names the class.
- Use the instance's existing filesystem for file-backed reads and the
  original URL methods for registering, resolving and revoking handles.
- Compare public behavior with the pinned Node 24.24.0, exercise the result
  in standalone Wasm, and verify that Buffer and Duplex alone do not gain
  the Blob implementation.

## Result

The compiler selects Node's own `internal/blob` and `internal/file` for
imports from `node:buffer`, file-backed Blobs and `node:stream/consumers`.
Node already converts strings and copies views. The binding shares the
resulting parts and records a range for each slice. Each reader walks its
own stack and copies only the bytes it hands to the caller. The file reader
checks the device, inode, length and modification time on each pull and
closes the descriptor before returning at most 64 KiB.

The loader installs Node's own object URL methods. Node makes the UUID
using the existing random source. The registry lasts for one loader
instance. Buffer and Duplex on their own omit the store. A program that
only reads Blob bytes omits the Web Streams implementation.

For streams, reuse the stack filter from the
[resource loader change](https://github.com/loopdive/js2/pull/10053).
An error with no V8 frames needs no frame removal. This keeps Node's
reader and writer cleanup independent of `vm` for ordinary Wasm errors.

On 28 December 2026 the generated `node-files.ts` grew by 197,229 bytes.
The LOC allowance covers the generated file because it holds the newly
reachable Node sources and the corresponding bindings in a single table.

## Verification

`tests/issue-10363-node-buffer-blob.test.ts` covers module selection,
separate registries, Wasm byte and text streams, all six stream consumers
and file-backed reads on WASI. The expected output uses Node v24.24.0,
including the underlying stat error for a missing file. Node v25.9.0
reports `ERR_INVALID_ARG_VALUE` for that case.

All 60 selected tests passed across the new file and the binding,
path, module and WASI filesystem suites. The suite filter left 21 other
tests unselected. The library generator's `--check` also passed.

After the CommonJS namespace change, the new regression and the upstream
selection test both passed. A program that copies every property of
`buffer` can construct a File from a Blob without naming either in the
import. All nine measured library selections kept their size when the
loader hints moved together.

Node's unmodified `parallel/test-blob-createobjecturl.js` compiled to Wasm.
Its common harness tries to restart with `--no-warnings` and stops at
`process.execPath` before testing the URL. The runner also flags the
constructor read as unverified. This file does not count as a pass.

A separate local comparison of the generated JavaScript library against
Node v24.24.0 matched 1,484 results. It checked 19 start and end values on
four composite inputs, four BYOB buffer sizes and 36 UTF-8 split points.

The file reader uses synchronous filesystem calls behind the asynchronous
interface. Changes that leave all four metadata fields unchanged can escape
detection. Worker transfer, structured cloning and the browser's separate
Blob implementation remain outside this change.
