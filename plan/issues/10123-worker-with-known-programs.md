---
id: 10123
title: "Worker for programs that are known while js2 compiles"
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
depends_on: [10122]
---

# Worker for programs that are known while js2 compiles

## Implementation Plan

The programs of `Worker`s are known while js2 compiles, each is compiled by itself, and the module of the program that
starts them holds them. What starts a thread is the host, through one import, `js2:threads.ask`.

- **Contract**, `src/shared/contracts/thread-host.ts`: the sections `js2:program` and `js2:shared-bytes`, the questions of
  `ask`, and the record of a thread in the shared memory: its mail, whether it was stopped, how it ended, and the newest
  message to it and from it.
- **Compiler**, `src/compiler/worker-programs.ts`: puts a global in place of `node:worker_threads`, finds the texts of
  `new Worker(text, { eval: true })` by the trial run (`ir/eval/trial`) and among constants, and joins the modules.
  `src/ir-option/threaded-program.ts` does so for `compile()` and the `js2` command, `src/run/run-program.ts` for the executable that runs a file at once.
- **Library**, `src/stdlib/worker-threads/`: `Worker`, `MessagePort` and the rest in JavaScript. A message is a structured
  clone as bytes in a shared block. `stdlib/web/cloneable.ts` holds the rules that `structuredClone` has too.
- **Hosts**: in Node `src/run/thread-cluster.ts` with a worker thread for each (`runCommand` of `@loopdive/js2/threads` for
  users), and native `src/native/threads-c.ts` with a process for each. Every thread is a host for those it starts, because
  its parent may be asleep.
- **Errors**: a command that is a thread (`isThread`) writes what ends it to a stream of its own, which its host hands to
  the parent. Before a thread sleeps in the shared memory it prints what it has.
- **A thread that is ended anywhere** must not leave the lock of the shared memory taken. In Node it is stopped first, with
  those that it started, and ends at the next lock it takes. A native host holds the lock itself while it kills a process.
- **A record is used again** only once its host has set `left`: until then a thread that ends may still touch it.

### Acceptance criteria

- `tests/fixtures/worker-messages.cjs` (30 kinds of messages, errors of `postMessage`, transfer, shared buffers, `terminate`,
  workers in workers) prints on linear memory what it prints in Node; a failing and an endless worker do so on WasmGC and native.
- The tests of test262 that start agents pass with agents written on top of `Worker` (#10124).
- Programs without `node:worker_threads` keep their bytes, but for the text of the library behind `structuredClone`.
- Quality: one place for each rule of structured cloning, one library for all targets, no host knowledge in it.

### Left for later

- Programs in files (`new Worker("./worker.js")`), `onmessage`, `MessageChannel`, `messageerror`, the global `Worker` of web pages.
- A module for a JavaScript engine that is no WASI command: its main thread would have to give its host the turn.
- Current Wasmtime starts no threads, so there such a program needs another host, such as Node.
- Each worker program holds the runtime parts it uses: 1 to 2 MB with a quick build.

## Result (2026-12-27)

- `tests/issue-10123-worker.test.ts` and `tests/issue-10123-threads-of-shared-bytes.test.ts` pass: the messages on linear
  memory, errors and ends on WasmGC and native, each compared with Node.
- 24 programs and targets without threads compile to the same bytes as before.
- A program that starts one worker takes about 40 seconds to compile with a quick build, since both programs hold the library.
