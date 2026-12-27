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
  imports, native through a system thread with state of its own. A Wasm runtime without a way to start threads gets an error.
- `workerData`, `postMessage`, `message`, `terminate`, `parentPort` and `isMainThread`. Values are copied by
  `src/stdlib/web/structured-clone.ts`; a SharedArrayBuffer travels as its address.

Depends on #10122.
