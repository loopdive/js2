---
id: 10458
title: "Python runtime: preserve a threaded interpreter in a Wasm snapshot"
status: done
completed: 2026-12-29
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

## Implementation Plan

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

## Result

The compiler uses the reactor's shared memory limits and preserves the
SDK start and its passive segments. The new start calls the SDK in each
instance and restores the heap in the parent only. One permanently
allocated word survives until the program exits. Reopening a snapshot
checks and replaces the previous tail function and data segment.
The dynamic linker now runs only for interpreters with extensions.
Threaded reactors with dynamic extensions and attempts to spawn during
snapshot preparation get explicit diagnostics.

A single 54,853,632-byte image exposed a V8 fatal invalid size error
in LLVM data conversion. Write the same three ASCII bytes per escape
directly in llvm-constants.ts. This avoids collecting one regexp match
per input byte.

Regression coverage in `tests/issue-10458-python-thread-snapshots.test.ts`
includes a second instance, repeated saves, growth, TLS, invalid
descriptors, active data and the LLVM encoding. Independent review
caught an offset ignored in a subview and a second memory in a guest.
Both cases have failing-before and passing-after tests. The five selected
Python and LLVM suites passed 30 tests. Typecheck and changed-file lint
passed. The existing private reactor emitted identical 18,946,671-byte
programs across 41 alternating pairs (median 42.66 and 40.73 ms).
One MiB of LLVM escapes was identical across seven pairs (22.70 and
3.66 ms). These are local observations on a shared machine.

The experimental CPython 3.14.6 guest from issue 10453 included the
blocking pipes experiment, static test extensions and the original
2,411 files of Lib/. The final 66,069,588-byte module after three
saves reproduced byte for byte. It ran via a local V8 worker harness
and natively with issue 10453's backend and Apple Clang 21 at -O3 on
ARM64. A separate package-cache hit emitted the same binary as a miss
and ran four Python threads with their own threading.local values.

Each target matched the cold-start control by test ID. Nine requested
modules yielded 623 starts, 592 successes, one failure and zero errors.
There were 36 skip events including subtests and three whole-module
skips by CPython's WASI policy. The remaining test_os_exec failure
requires os.execv. test_hmac passed 142 with three 8 GiB skips.
test_capi.test_pyatomic passed all 63. This measures the integration
build. The bundled interpreter and runtime worker policy did not change.
