---
id: 10632
title: Budget direct indexed loads independently of their wrappers
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

On 64d1b9b756 a native indexed read of a Uint8Array uses a 461 byte
load. LLVM sees an inline request for it behind a 239 byte reader, but
the direct call in the same kind of loop gets the 384 byte limit for
the reader. The direct call remains in the ARM64 loop.

- Keep the decision in src/native/loop-readers.ts. Use the existing
  call and exception traversal. Distinguish the cost of copying a
  direct load from that of expanding a wrapper plus the load it calls.
  Use the same eligibility check and the same copy budget for both.
- Preserve the existing wrapper opportunities when a program calls
  the load both ways. Avoid a second traversal of instructions, a
  special case for a particular runtime function or new target flags.
  Leave indirect calls, exceptions, tail calls and all element
  semantics unchanged.
- In the existing native call tests exercise the size limits, mixed
  callers in either declaration order and the actual native result.
  Compare identical dynamic indexed reads with and without a short
  wrapper. Check the impact on the existing for loops, the size of
  generated code, and results against Node and compiled Bun.

## Result

The native selector uses the existing call walk to record whether a
potential reader calls another reader. Only loads without such callers
can use the 512 byte allowance. Both forms use Reader.isLoad and share
the same four-copy budget. This keeps the original decisions on either
side of a wrapper call regardless of declaration order.

An earlier variant gave the existing readers priority and spent any
remaining copies on the larger loads. It made one 4096-byte for-loop
control slower by 1.7 and 1.8 percent on two baselines with ten million
reads. The final selector keeps the existing code for that loop.

On Apple arm64, two million dynamic reads per timed call after four
warmups, 40 rotating groups per input, the three do-while cases on
64d1b9b756 take 18.7 to 27.9 percent less time in the paired comparison.
With the attached-view and wide-counter changes the reduction is 30.9 to
47.8 percent. Node 24.24.0 and compiled Bun 1.5.0 still lead there.
The six for-loop controls have identical machine instructions before
and after on each baseline. The three target programs add 1140 to 1400
bytes of native code. These results concern warm loops on a shared host.

All 2880 measured processes agreed with independent warmup and timed
checksums. All 13 focused tests passed, including execution of a larger
direct load, both definition orders and the size limits.
