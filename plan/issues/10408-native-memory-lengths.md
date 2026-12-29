---
id: 10408
title: "Native LLVM: use the checked byte count for bulk memory operations on 64-bit targets"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: compiler
goal: standalone-mode
related: [9357, 10367, 10323]
---

## Problem

The CPython 3.14.6 test_hmac module completes on Wasm but the ARM64
program built at -O3 stops during memmove. An i32 length derived from
a packed i64 reaches the range checks with its upper bits cleared.
Apple Clang 21 can then pass the original 64-bit register to the host
copy operation. The same program passes at -O0.

## Implementation Plan

Use FunctionTranslation.#bulkMemory in src/native/function-to-llvm.ts
for all three operations. Machine.byteCountType in src/native/machine.ts
selects i64 in native-machine.ts and i32 in webassembly/wasm-machine.ts.
Reuse the native count in nativeMachine.range for both addresses and in
the intrinsic. Update the declarations and the initial data copy in
src/native/module-to-llvm.ts. Require one conversion per dynamic count.
Exercise the cases in tests/issue-9357-native-programs.test.ts so that
the existing macOS ARM64, Linux and Windows jobs run the regression.

- Reproduce the failure on a small Wasm program independent of CPython.
  Compare V8 and an optimized native program. Exercise a nonzero high
  word next to a short length, overlapping ranges and boundary checks.
- Pass the checked unsigned length to the native memory intrinsic.
  Share the conversion between the bounds checks and the call for
  memory.copy, memory.init and memory.fill. Keep the LLVM-to-Wasm
  target's i32 operations and the same bounds and overlap semantics.
  Keep target-specific declarations and calls in agreement.
- Compare unmodified CPython 3.14.6 test_hmac on Wasm and native ARM64
  at -O3. Verify success IDs and skip events. Run native instruction,
  program and LLVM-to-Wasm tests, examine code size and performance,
  and compare the other runtime modules against the same input snapshot.

## Result

The native backend uses one zero extension from i32 to i64 for the
count of a bulk operation. Both range checks and the LLVM call see
the same number. The WebAssembly backend still uses i32. No changes
to CPython, optimization levels or the upstream tests were required.

On Apple Clang 21.0.0, ARM64 macOS and -O3, the original program in
each of the new memory.copy, memory.init and memory.fill cases failed.
The fixed programs return exactly the bytes from V8. The out-of-range
case still traps. The optimized Wasm outputs for copy and fill match
their predecessors byte for byte.

With the bundled runtime, test_hmac went from a native process abort
to the same 90 passes and 52 skip events as Wasm. test_struct stayed
unchanged. A second comparison used the test-enabled runtime from
the memory map branch (b5da421271269a) with the five C test modules
and the native backend from this change. The 72 other module reports
were unchanged. Both targets now have 10,883 passes across those 73
modules. Four assertion failures and 166 errors remain across five
modules, plus one import error. No incomplete run counts as a pass.

Reproduce with the pinned, unmodified CPython 3.14.6 Lib tree from
tests/dogfood/cpython/README.md. The command exits 1 on skip events.
Compare the two JSON lines by test ID and skip reason.

```sh
node --import tsx scripts/check-cpython.mjs "$lib" --target both --timeout-ms 900000 test.test_hmac test.test_struct
pnpm test tests/issue-9357-native-programs.test.ts
```
