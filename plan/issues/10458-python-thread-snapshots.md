---
id: 10458
title: "Python runtime: preserve a threaded interpreter in a Wasm snapshot"
status: in-progress
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10103, 10393, 10448, 10453]
---

## Problem

The CPython 3.14.6 reactor built with WASI SDK 29 for
wasm32-wasip1-threads runs the original Lib/test modules from a cold
start. RunningInterpreter.open fails on its wasi.thread-spawn import.
Supplying that function alone leaves an imported shared env.memory.
The linker currently replaces the data section and drops data-count.
That invalidates the SDK's memory.init and loses passive TLS data.
Moreover, active segments would overwrite live Python state whenever
another worker instantiated the same module.

## Implementation plan

- Let the compiler prepare this reactor on its own shared memory, with
  the limits from the module. Refuse thread creation while preparing
  the snapshot. Keep the existing private-memory program bytes stable.
- Retain the SDK's initialization and per-thread data. Store the Python
  state in the module so that only the parent restores it. Preserve
  the worker entry, memory bounds and the ability to save again after
  adding files or loading bytecode. Reuse section encoding and export
  filtering across both memory kinds.
- Exercise multiple restores, growth, TLS, mutation by a second instance
  and invalid inputs. Compare original CPython tests on Wasm and native
  ARM64 at -O3 using the experimental threaded guest and the native
  thread service from issue 10453. Report skips and failures separately.

Switching the shipped interpreter, linking threaded dynamic libraries
and scheduling Wasm workers at runtime are separate tasks.
