---
id: 10361
title: "readSync and writeSync of a WASI command take a position"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: easy
task_type: feature
area: runtime
goal: ir-full-coverage
sprint: current
related: [9287, 9442, 9511]
---

# #10361: readSync and writeSync of a WASI command take a position

## Problem

On https://runtimes.js.org/#wasi js2 passes 18 of 19 programs. The one it fails, `read-part`, calls
`readSync(file, bytes, 0, length, position)`. The small `node:fs` of a WASI command (`src/stdlib/system/files.ts`) refused every
position with an error of its own, on WasmGC and on linear memory. Reproduced on f3c508b4d.
Only programs that need more of `node:fs` get Node's own `fs`, which has positions already.

## Implementation Plan

- `src/stdlib/system/files.ts`: `readSync` and `writeSync` call `fd_pread` and `fd_pwrite` where a position is given.
  Both are in `HOST_CALL_PARAMETERS` already, so neither backend changes. The checks of the argument are Node's. `refusePosition` goes away.
- `src/stdlib/system/streams.ts`: `shareBytes` describes the shared bytes to a call, in place of two copies of it.
- A program that names `readSync` now imports `fd_pread` even if it only passes `null`, so the hosts that js2 brings
  need an answer: the WASI 0.3 component (`preview3/calls.ts`) reads and writes at the position, and `buildWasiPolyfill`, which has
  no files, answers `ESPIPE`.

Acceptance:

- `tests/issue-10361-read-and-write-at-a-position.test.ts` passes on both backends with the output of Node 25.9.
- The calls answer the same on WASI 0.1 and 0.3 (`tests/issue-9442-wasi-0-3-component.test.ts`).
- Code quality: one loop over blocks for both calls, no second copy of the read and write code in the component.

## Result

Measured 2026-12-28 with the page's own `read-part` program, bundled the way the page does it, on Wasmtime 52 and in Node 25.9:

| Target                      | Before               | After               |
| --------------------------- | -------------------- | ------------------- |
| WasmGC, `--target wasi`     | error, 256,447 bytes | pass, 252,964 bytes |
| WasmGC, `standalone` + WASI | error, 243,979 bytes | pass, 240,659 bytes |
| linear memory + WASI        | error, 379,771 bytes | pass, 377,095 bytes |

A program that calls `readSync` with `null` only grows by 4 KB on WasmGC and 8 KB on linear memory.

Left as it was: without a position, `readSync` answers at most one block of the shared memory (48 KB) at a time.
