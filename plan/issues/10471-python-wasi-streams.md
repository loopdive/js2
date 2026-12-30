---
id: 10471
title: "Python runtime: wake guest stream operations when another WASI thread changes readiness"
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
related: [10403, 10413, 10417, 10453, 10458, 10463]
depends_on: [10438]
---

## Problem

The CPython 3.14.6 guest can now start a genuine second thread. In the
492-module runs on 2026-12-29, test_ssl exceeded the 180 second limit on
both Wasm and native ARM64. The guest poll implementation inspects the
descriptors once, then spends the whole interval checking only the clock.
Loopback connect can make a listener readable while a server waits.
Blocking pipe operations and accept still assume a single thread.

## Implementation Plan

- Coordinate readiness for the private guest descriptor table in
  scripts/cpython-interpreter. Use one lock and one waiting protocol for
  blocking operations and poll. Release the lock while waiting and
  reevaluate readiness after a change. Retain the original deadline.
  Keep nonblocking calls, closure, error and single-thread semantics.
- Reuse the existing pipe buffers, descriptor event predicates and
  loopback connection queue. Keep the same WASI guest filesystem and
  network isolation. Add no host service. Keep the timer and synchronization
  code separate from descriptor allocation and data transfer.
- Reproduce the delay on the real guest. Cover a wake during a timed
  poll, a blocked read, a full writer, accept, disconnects, invalid
  descriptors and timeouts. Check the original CPython tests and compare
  success IDs on Wasm and native ARM64 with -O3. Record failures and
  skips independently. Do not edit the upstream tests or platform policy.

## Result

A descriptor lock, change notification and stream pins now serve pipes,
socket pairs and loopback sockets. A blocked request drops the lock,
waits for a change and checks the same deadline. A concurrent close or
dup2 cannot redirect it to the replacement descriptor. The single-thread
build needs no pthread synchronization. The build reuses one source list
and extension compiler for both WASI targets. The threaded guest loads
the original six test libraries through the shared-memory linker in
[10530](10530-python-thread-extensions.md).

The guest woke a timed select after 82 to 89 ms when data was scheduled
at 80 ms. The previous call used its full 651 ms timeout. All eleven
standalone stream regressions passed on Wasm and native ARM64 -O3.
The unmodified CPython 3.14.6 test_ssl runs now report 176 successes and
20 upstream skips on both targets, replacing timeouts. test_hmac kept
142 successes and three memory skips. The packaged interpreter grew
from 11,035,498 to 11,036,195 bytes and its standard library was unchanged.

For 20 alternating local measurements of 1,400 guest socket and pipe
round trips after warm-up, the median CPU time was 227.5 ms compared with
222.2 ms before. Startup measured 37.6 vs 37.0 ms. These timings overlap
under concurrent load and do not establish a speedup. The combined
main verification passed type checking, all seven gates and 163 tests.

## Permanent regression coverage

`tests/issue-10403-python-guest-pipes.test.ts` and
`tests/issue-10417-python-loopback.test.ts` cover descriptor lifetime,
readiness and guest I/O. Run `tests/dogfood/cpython/streams.mjs` with
the threaded guest for the blocking cases.
