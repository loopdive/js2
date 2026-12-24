---
id: 8920
title: "IR path: a compiled program has no input or output, so linear memory programs can only return numbers"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: n/a
goal: platform
related: [2643, 4565, 7188, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8920 — IR path: a compiled program has no input or output, so linear memory programs can only return numbers

## Problem

Linear memory output is the one that runs on engines without WasmGC, which are
the ones that matter for embedding. The programs run there, but they cannot talk:

- `console.log` compiles and prints nothing: the module has no imports.
- The `wasi` target of the Prepared path refused all 13 programs tried, even one that only
  computes with numbers (`js.string.const is unavailable under string-const policy storage=unsupported`).
- Exports take and return primitives, so text cannot go in or out.
- `Date.now()` answers 0, as no clock is there to ask.
- `JSON.parse` in a program without top-level code traps (`JSON.parse in a program without top-level code`).
  A module that only exports functions, the usual shape on an edge platform, is
  such a program. One unrelated top-level statement makes it work.
- The CLI cannot select this path; `--target linear` is the older linear
  backend, which compiled 1 of the 13 programs, and drops `console.log` without a message.

Measured 2026-12-24 at `93444e9a1` with `compilePreparedBenchmark`.

## Implementation Plan

1. One backend-independent output and input operation in the IR (bytes to and
   from a file descriptor), lowered to WASI `fd_write` and `fd_read`. On linear
   memory the bytes are already where WASI wants them.
2. `console.log`, `process.stdout.write`, `readSync` and `writeSync` ask that
   operation. Clock and random use the same provider table.
3. Remove the top-level-code condition from `JSON.parse`.
4. A CLI switch for the path once 1 and 2 work.

Acceptance: `examples/cloudflare-worker/handler.ts` compiled to linear memory
answers the same request on Wasmtime, in workerd and in wazero; both backends
share the operation and its provider table.
