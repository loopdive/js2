---
id: 10123
title: "Worker for programs that are known while js2 compiles"
status: ready
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: hard
task_type: feature
area: ir
goal: test262-conformance
sprint: current
parent: 10121
depends_on: [10122]
---

# Worker for programs that are known while js2 compiles

## Implementation Plan

- `new Worker(...)` with a file (`"./worker.js"`, `new URL("./worker.js", import.meta.url)`) or, with `eval: true`, with a text
  whose value the compiler knows. The parts of a text that are only known at run time may be numbers: a hole becomes a
  parameter of the program, checked when the worker starts (the rule of `tests/test262-agent-programs.ts`, moved to `src/`).
- Any other text: a compile warning that names the place, and an error when it is reached, as for other unsupported code.
- Each program is compiled by itself and lies in a custom section of the main module, as the module for loop helpers does.
- The host starts the thread and hands it the module and the shared memory: Node and web pages through the generated
  imports, native through a process of its own, with the shared memory in both. A Wasm runtime without a way to start threads gets an error.
- `workerData`, `postMessage`, `message`, `terminate`, `parentPort` and `isMainThread`. Values are copied by
  `src/stdlib/web/structured-clone.ts`; a SharedArrayBuffer travels as its address.
- A thread that ends, or is stopped at any place: the lock of the shared memory holds the number of the thread that took
  it, and a function `end(thread)` waits for the lock unless that thread has it. Then it walks the list from its first waiter
  along `next`, whose one write is what puts a waiter in or takes it out, drops those of the thread and writes the links back
  and the end of the list again. The host calls it once the thread is gone.
- A web page's own thread cannot sleep: such a program gives its host the turn instead (`yieldsToHost`), and the host enters
  it again at the deadline or when its mail changes (`Atomics.waitAsync` on it in JavaScript).
- Timers use their blocks again, so that a program can run for ever.

Depends on #10122.
