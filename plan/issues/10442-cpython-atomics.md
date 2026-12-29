---
id: 10442
title: "Native: translate atomic C operations from CPython and preserve Wasm fences"
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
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

## Result

WASI SDK 29 emits 186 atomic instructions when compiling the original
Modules/_testcapi/pyatomic.c with -matomics -mbulk-memory and building
the other 38 files as before. The linker used to stop at atomic.fence.
The compiler now translates the fence and all 63 integer encodings.
tests/issue-10122-shared-native.test.ts compares 70 cases with V8,
including both outcomes of every compare-exchange. It also checks
alignment, bounds, linking and the indices following a fence.
tests/issue-10170-llvm-optimizer.test.ts checks that the optional LLVM
round trip retains a fence and an exchange. LLVM keeps the access even
when adding zero and discarding the result.

The original 63 test.test_capi.test_pyatomic cases passed on Wasm and
on a native ARM64 executable built with -O3. Separately, four workers
calling CPython's C atomic helpers agreed on the counter, sum of old
values, flags and wrapped byte for five runs per target.

In the 492-module integration run with the Python changes in PR #10232,
each target kept all 32,753 successes. The 63 already passed with the
ordinary C build, which had no atomic instructions. A separate experiment
that changed the interpreter exports and built all 39 sources with
atomics lost test_tracemalloc.test_snapshot on both targets. Neither
that interpreter nor any build flag change to CPython ships here.
Creating threads from Python and translating memory.atomic.wait64
remain open.
