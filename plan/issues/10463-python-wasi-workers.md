---
id: 10463
title: "Python runtime: run CPython tests in a shared WASI worker group"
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
related: [10323, 10453, 10458]
---

## Problem

The CPython 3.14.6 snapshot from issue 10458 ran 623 tests on each
target with an experimental host. On 2026-12-29 the same program in
the regular wasmRunner failed before test.test__interpchannels with
`Import #4 "wasi": module is not an object or function`. A parent that
waits inside Python cannot service the event loop to start another
thread or handle a worker trap. The existing per-module timeout only
owns one worker.

## Implementation Plan

- Keep the normal CPython entry, output, timeout and test accounting.
  Let scripts/check-cpython.mjs accept a prelinked interpreter as an
  explicit alternative to the dynamic C test directory. Identify the
  selected artifact in the report. Keep source and inventory checks.
- Share the program's WebAssembly.Module and a fresh shared memory
  across the workers of one invocation. Read limits using the existing
  interpreterMemory helper. Keep the parent and all WASI workers under
  one supervisor outside the guest. Route nested spawn requests to it
  with a synchronous reply. Use the existing Python runtime services.
- Reuse the same lifetime and error handling for one or many workers
  in tests/dogfood/cpython. Propagate child failures even when the
  parent is waiting. Terminate the whole group after success, timeout
  or a trap. Keep ordinary programs isolated.
- Cover independent and nested launches, arguments and IDs, shared
  memory, timeout and failure paths. Run unmodified CPython tests,
  compare the outcome IDs on Wasm and native ARM64 -O3, and measure
  the existing private-memory runner. No changes to test.support,
  platform detection, suite discovery or pass criteria.

## Result

The Wasm runner now owns all workers of one module. A child can request
another worker while its parent waits. The same supervisor ends a
private or shared invocation on success, error or timeout. The
`--interpreter DIR` option takes a prelinked interpreter and its matching
library, records both digests and keeps the release inventory check.
Recording successful tests also handles a test that stores an integer
in `self.id`.

The focused tests in `tests/issue-10463-python-wasi-workers.test.ts`
cover nested launches, distinct IDs, separate heaps, cleanup, child
traps while blocked or returning, invalid imports and artifact selection. The private build
kept all 492 inventory entries and passed test_bool 31/31. A seven
module run of the prelinked Wasm interpreter reproduced all verdicts
by ID on both targets, with 1,511 successes in 1,714 starts.

Both local integration runs selected all 492 CPython 3.14.6 modules.
They used the shared snapshot from issue 10458, a static build with
six test extensions, the original Lib files, the local hashlib vectors
and experimental blocking pipes. Native ARM64 with Clang 21 at -O3
also used the pthread service from issue 10453. Both ran test_hmac
with 142 successes and three 8 GiB skips. The full runs stayed red.
Wasm reported 32,638 successes, native 32,680. The 42 extra native
successes all belong to test_struct. The Wasm module trapped during
shared memory growth. Both targets timed out in test_ssl after 180 s.
Neither the interpreter build nor changes to guest I/O ship here.
