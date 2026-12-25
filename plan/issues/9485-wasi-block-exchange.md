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

The example cleared a buffer for all that is left of a frame before each read of 64 KiB, eight times the frame in sum, and
copied every run into a new write buffer. It has one buffer the size of a frame now, reads each byte to where it leaves
from, and copies only the start of the next frame. One message of 64 MiB, two series of 5 runs against the host of main
with one read buffer:

| | time before | after | memory before | after |
|---|---|---|---|---|
| native | 62 / 67 ms | 70 / 70 ms | 6 MB | 4 MB |
| linear memory | 136 / 154 ms | 128 / 133 ms | 22 MB | 20 MB |
| WasmGC | 274 / 274 ms | 225 / 236 ms | 41 MB | 24 MB |

Native is level: 62 and 84 ms before, 64 and 68 ms after, best of 30 for two copies of each binary. The same host in C
needs 75 ms and 3 MB.

Measured in kB instead of whole MB, the native host needs 3,560 and the one in C 3,330. Its data is smaller (1,460 against
2,150); its program is larger, and it loaded the mathematics library without calling it. A native program links that
library only where it calls it now: 3,290 kB.

The old host lost the last elements of a body two bytes above the cap: it took a read that filled its buffer for the
end. `tests/issue-2521-native-messaging-rechunk.test.ts` covers the sizes around the cap.

`process.stdin` hands out chunks of 64 KiB as node does (32 KiB before), each read without a second copy: half as many
waits for the host, which were a third of the time of a host that reads `process.stdin`.

Modules are 4 to 7 kB smaller. `tests/issue-9485-wasi-block-exchange.test.ts` covers both backends.
