---
id: 10442
title: "Native: translate atomic C operations from CPython and preserve Wasm fences"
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
related: [10122, 10393, 10438]
---

## Problem

The 2026-12-29 runs of CPython 3.14.6 on 21e30fa75aefed found 148
errors per target involving thread creation. Before a guest can start
threads, the native path must accept the operations the C compiler
emits for synchronization. With WASI SDK 29, -O2 -matomics -mbulk-memory,
CPython's Python/lock.c emits two fences, one word exchange and two
byte exchanges. Modules/_testcapi/pyatomic.c also uses narrow additions,
bitwise operations and 64-bit arithmetic.

On eb25f229f05c87 four separate Wasm probes run in V8. The native
compiler refuses atomic.fence (0xfe 3), i32.atomic.rmw8.xchg_u (67),
i64.atomic.rmw.and (45) and i64.atomic.rmw.add (31).

## Implementation Plan

- Teach src/link/instructions.ts to retain the reserved fence byte when
  linking an extension. The native scanner must consume it too.
- In src/native/atomic-operations.ts replace the hand-picked operations
  with the seven Wasm access widths shared by the integer instruction
  groups. Use LLVM's sequentially consistent operations. Keep truncation,
  unsigned extension, alignment traps and compare-exchange semantics in
  one place. Shrink the dispatch in src/native/function-to-llvm.ts.
- Compare return values and memory contents against V8 on ARM64 with -O3.
  Include unsuccessful exchanges, overflow, nonzero offsets and traps.
  Check the existing atomic LLVM output, and exercise CPython's original
  C tests built with atomics on both targets. Report exact test coverage.
- This is a prerequisite for native threads. Keep guest thread capability
  reporting unchanged until the runtime can schedule them. Add no host
  imports or test exemptions.
