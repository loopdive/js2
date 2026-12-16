---
id: 7766
title: "Try matching formal counts first in Prepared method dispatch"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
horizon: s
sprint: current
feasibility: easy
reasoning_effort: medium
goal: ir-full-coverage
parent: 7349
---

# Try matching formal counts first in Prepared method dispatch

The native WasmGC dispatcher tests allocation type and lifted function signature for each candidate. On Acorn 8.16.0's ES2025 self-parse, 960,728 of 1,082,202 successful source-closure calls supplied exactly the target's formal parameter count. All three instrumented parses produced the same counts. In the previous order the successful arms required 5,496,771 tests of candidate arms. Replaying the same hits with matching counts first requires 1,974,688.

## Implementation

Partition the existing entries by whether the actual count matches the formal count. Lifted signatures include the closure's self parameter followed by its formals. Different formal counts therefore cannot match the same function reference. Preserve the relative order within both partitions so overlapping carriers for a given signature retain their precedence. The same arms handle argument conversion, omitted and surplus arguments, receiver installation, exceptions and builtin fallback.

## Verification

The end-to-end regression in `tests/issue-7766.test.ts` replaces a zero-parameter method with a one-parameter method during argument evaluation. It checks which function sees the receiver on each call, and checks that a wrong expected answer fails.

The December 3 integration compiler produced an import-free Acorn module with zero abort bodies. The old and new builds matched V8 on all 23 full syntax trees. Optimized size stayed at 8,287,695 bytes. The baseline O4 module was `61cb75ac2f6111c8063e1be6d94db5fa4c281e90f10e1ebc8f653d95a0c3bfd9` and the candidate was `de32bccd4f686a8a1107548aeac1591235db9db9f8e1c0f9d1eb7dbd4044da33`.

Four processes ran 72 balanced ABBA/BAAB quartets after seven warmups. The median paired time per warm parse fell 1.86% and parser-thread CPU fell 1.79%. The candidate won 46/72 elapsed and 50/72 CPU comparisons. Process medians were 199–215 ms for the candidate, 79–83 ms for the legacy direct path and 4.26–4.64 ms for V8. The 230,975-byte input and ES2025 module options were identical. Harness setup took 18–30 ms, and the first IR parse took 1.67–1.80 s. Compiling the candidate took 371.66 s plus 178.65 s for Binaryen O4 on the development machine.

The paired original Test262 runs covered 20 files spanning ordinary calls, bound functions, arguments, Reflect.apply and optional calls. Both compilers had the same 14 passes, three runtime failures and three compile errors, with the same errors and abort bodies. Eight separate runtime probes agreed with V8, including method rebinding, omitted and extra arguments and exceptional exit. The JS-host and direct-Standalone fixtures had identical bytes before and after the change. The timed compiler included the Acorn integration work in Session B.

On main commit `d1a2714297e8`, the new end-to-end regression passed. The two existing native invocation suites reproduced the same eight failed tests on baseline and candidate, with 98 existing tests passing on each.
