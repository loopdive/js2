---
id: 10448
title: "Native: preserve WASI thread state and link atomic waits for C programs"
status: in-progress
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10122, 10123, 10393, 10442]
---

## Problem

A WASI SDK 29 reactor can start pthreads and use the thread-local keys
and atomic helpers that CPython needs. A test driver supplies four
workers sharing one memory. With no JavaScript SharedArrayBuffer
library in the program, native linking fails to find js2_atomic_wait
and js2_atomic_notify. Supplying those two existing functions reveals
a second problem. Clang's __stack_pointer and __tls_base are ordinary
mutable WebAssembly globals. The Wasm workers have one instance each,
but native workers overwrite each other's pointers.

The C reproducer built with -O3 and the atomic instruction support
from issue 10442 passed twice in V8. After linking the missing symbols,
all four ARM64 runs reported the wrong thread-local value. Giving each
worker its own globals in the generated LLVM made all four agree with
V8 on 400,012 increments, distinct keys and four destructor calls.

## Implementation Plan

- Separate the native wait and notification functions from the reservation
  of the JS shared buffer in src/native/shared-bytes-c.ts. Select the
  functions the translated program needs in src/native/build-executable.ts.
  Reuse the current implementations for both kinds of program.
- When C uses the WASI thread entry, share the memory and keep the
  instance's mutable variables local to each native thread. Keep LLVM
  declarations and definitions consistent, including per-call scratch
  space. Preserve normal non-threaded output.
- Compare V8 with ARM64 at -O3. Verify that workers keep their stack
  pointers and thread-local state across concurrent access to shared
  data and that direct wait and notify instructions link without a
  second memory. Run the existing shared-buffer tests as controls.
- No new host imports. Starting a thread in the embedded Python runtime
  also needs a threaded CPython build and a scheduler. This change
  covers the native execution contract for C libraries.
