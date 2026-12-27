---
id: 10121
title: "Programs on several threads: Worker and shared memory"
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
---

# Programs on several threads: Worker and shared memory

Asked for by the project lead on 2026-12-27: js2 is to start several threads, for ordinary programs too, first of all so
that the 95 test262 files up to ES2026 that start agents count on the runtimes page. Today `Worker` is a compile error,
and a SharedArrayBuffer is shared by name only (#8365): its bytes are an array of the one program that made it.

## Children

- #10122: the bytes of a SharedArrayBuffer in a shared memory, with real atomic operations and waits.
- #10123: `Worker` of `node:worker_threads` and of web pages, for programs that are known while js2 compiles.
- #10124: `$262.agent` over that `Worker`, without rewriting a test.

## Checked on 2026-12-27

A module with WasmGC types and a separate shared memory runs in Node 25.9 on three threads: `memory.atomic.wait32` puts
them to sleep and a notify with count 1 wakes exactly one of them. The same module form works for linear memory, where
the shared memory is a second one. Native starts a process for each thread.

## Result (2026-12-27)

All three children landed in one pull request. Tests: `tests/issue-10122-shared-programs.test.ts`,
`tests/issue-10123-worker.test.ts`, `tests/issue-10124-agents-on-worker.test.ts`.
