---
id: 10122
title: "A SharedArrayBuffer in a shared memory, with real atomic operations"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: hard
task_type: feature
area: ir
goal: test262-conformance
sprint: current
parent: 10121
related: [8365, 8540, 8846, 8929, 9566]
---

# A SharedArrayBuffer in a shared memory, with real atomic operations

A program that runs beside others on their own threads shares the bytes of its SharedArrayBuffers with them, on WasmGC,
linear memory and native. Any other program keeps its module byte for byte.

## Implementation Plan

### Decision: one shared memory beside the objects

The bytes lie in a memory of their own, which all programs of a cluster import. It is a second memory on linear memory
and the only one on WasmGC, so the three targets share one design. Objects stay private to each program. The alternative
for linear memory, all programs in one memory, would need a base address for each program's static data, a heap that
grows in pieces and a collector that knows foreign addresses, and would not help WasmGC.

### How a program reaches it

As it reaches the clock (#8920). `src/shared/contracts/shared-bytes.ts` names functions of plain numbers: allocate, read
and write 1 to 8 bytes, compare-exchange, and the list of waiters. The realm's bodies call them. The code for them is one
small module of its own (`src/runtime/platform/shared-bytes/`), the same for all programs. Each thread has an instance of it on
the one memory, and the program imports the functions with `connectHosts`, after its objects are lowered. So no program
has a second memory, and neither the IR, the linear lowering nor the encoder learns of one. An access costs a call; if
that shows in a measurement, the functions can be written into the program later, behind the same names. Native lowers
the module through LLVM too, which needs the atomic operations in `src/native`.

### The carrier

A shared buffer has an empty byte array, and its `byteOffset` slot holds the address of its block, which is never 0. In front
of the block lie the byte length, because `grow` is seen by all programs, and the maximum. The array of an element that
exists is empty only there, so its length tells the kind of the bytes (`inSharedMemory`). Another program names a
buffer by the address, whose lowest bit says whether it can grow. `readBits` and `writeBits` (`realm-buffer-bodies.ts`) choose there. The bodies that work on whole
byte arrays (slice, copy, fill, search, resize, base64) go through one function that copies between the two kinds.
Removed by this: their own `sequence.copy` calls.

### Atomics

`dynamic-atomics.ts` keeps its steps. In such a program, read-modify-write repeats read, combine and compare-exchange until
nobody came between, with the same `combine` as today. An element of a TypedArray is read and written with one atomic
instruction of its size, so it never tears. A DataView writes byte by byte, as the specification allows.

`wait`, `waitAsync` and `notify` need one list of waiters for all programs, in the order of the waits (§25.4.1). It lies in the
shared memory, behind a lock: a record is its address, its state and the next one. A blocking wait sleeps on the
state of its record. A promise's record is looked at when its program is idle, which sleeps on a word of its own.

### Quality

- The only new choice in the bodies is "which kind of bytes", in one place each for elements and for ranges.
- No body of `src/runtime/wasmgc` names a memory.
- Programs without threads: byte-identical modules over the test262 sample and the playground examples.

### Native

`src/native/atomic-operations.ts` has the atomic instructions, and the module of the functions becomes a second LLVM module
beside the program. Its memory is one that other processes can see, and `wait` is the system's futex. A thread will be a
process there (#10123): the state of a program needs no change, and a process can be ended at any time.

### Files

`node:fs` in a WASI or native program gives the host the bytes of a shared array through a copy of its own.

### Limits, for #10123

- A thread that is stopped from outside leaves its waiters in the list, and the lock taken if it was in such a part.
- A program with such buffers sleeps while it waits for a deadline. A web page's own thread cannot.
- The bytes of a block are not used again, as no program knows whether another still has the buffer: 2 GB in all, and 16
  bytes for each timer.

### Acceptance

- Two instances of compiled programs on two threads see each other's writes, on the three targets.
- 1,000,000 `Atomics.add` from each of four threads give 4,000,000.
- The order and number of woken waiters are those of the specification, for `wait` and `waitAsync` mixed.
- `Atomics` and `SharedArrayBuffer` of test262 pass as before without threads.

### Review

With fresh context, 2026-12-27: `fill` spread values of other threads, a trap left the lock taken, `__js2wasm_agent_clock` left
a waiter in the list, copies were slow (10 MB own to shared: 144 ms, now 30 ms) and units misplaced or too long. All fixed, with
tests in `tests/issue-10122-shared-programs.test.ts`, `tests/issue-10122-shared-bytes.test.ts` and
`tests/issue-10122-shared-native.test.ts`. The limits above are what stays.
