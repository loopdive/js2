---
id: 9485
title: "Prepared path: a command and its WASI host exchange the bytes of an array as one block"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
depends_on: [9287, 9475]
related: [8920, 9287, 9314, 9450, 9475]
---

# #9485: bytes to and from a WASI host

## Problem

`readSync` and `writeSync` of a WASI command move every byte by two calls: `__js2b_load` or `__js2b_store` for the shared
memory, and an element read or write of the array as a value of any kind. After #9450 and #9475 this is 88 % of the time
of the native messaging host (`examples/native-messaging/nm_js2wasm_node_fs.ts`, profile of Wasmtime 52, 8 MiB messages).

## Implementation Plan

| Module | Change |
|---|---|
| `src/shared/contracts/system-calls.ts` | two more functions, `load_bytes` and `store_bytes`, whose first parameter is an array. The table names the kinds of parameters in place of their number |
| `src/backend/wasmgc/resources/native-system-calls.ts` | their rows find the array's data and place, then call a function without a body of its own, as `native-text-copies.ts` does |
| `src/runtime/platform/wasi/system-calls.ts` | that body: `memory.copy` on linear memory, with WasmGC, which has no instruction between a memory and an array, a loop that reads or writes eight bytes of the memory at once |
| `src/stdlib/system/` | `readInto` fills the caller's array, without an array in between; `storeBytes` is gone |

- **Reused:** the place for a body that the finished module gets (#9314), `counterLoopInstrs`, `carrierOf`.
- **Removed duplicate:** the four operands of a buffer's slots were listed twice in `native-realm-buffers.ts`; both ask
  `realmBufferCarrier` now.
- **The copy finds the array's length itself** and answers how much it copied. `length` is a getter that a program can
  replace, and with the replaced one the first version read and wrote the heap behind the array on linear memory (found in
  review). The library no longer asks for the length of what it writes.
- The shared memory stays between the host and the array. A read straight into the array would save one `memory.copy`,
  under 1 ms per 8 MiB.

Acceptance: node's output for both backends; correct at any offset and for messages larger than the shared memory; no
second way to copy left in the library.

## Result (2026-12-25)

`examples/native-messaging/nm_js2wasm_node_fs.ts`, ten messages of 8 MiB, Wasmtime 52.0.1 and Node 24 on the same box,
whole process divided by ten, median of 3 to 6 runs, output identical:

| ms per message | before | after |
|---|---|---|
| linear memory | 250 | 15 |
| WasmGC | 301 | 49 |
| Node | 30 | 30 |

guest271314's benchmark, one message of 64 MiB, best of 5: eight bytes at once take WasmGC from 379 to 307 ms.
The example cleared a buffer for all that is left of a frame before each read of 64 KiB, eight times the frame in sum. It
keeps one of 64 KiB now: WasmGC 224 to 162 ms, linear memory 81 to 67 ms (best of 6, box otherwise idle).
`process.stdin` hands out chunks of 64 KiB as node does (32 KiB before), each read without a second copy: half as many
waits for the host, which were a third of the time of a host that reads `process.stdin`.

Modules are 4 to 7 kB smaller. `tests/issue-9485-wasi-block-exchange.test.ts` covers both backends.
