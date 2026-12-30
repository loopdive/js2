---
id: 10531
title: "Python runtime: share repeated large appends in guest temporary files"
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
related: [10375, 10404, 10471]
---

## Problem

The Python filesystem supports sparse files beyond 4 GiB. Sequential
writes of the same large buffer still allocate memory for each copy.
The upstream CPython 3.14.6 ZIP64 stored archive test writes about 6 GiB
of repeated data. Both Wasm and native ARM64 exhaust the wasm32 heap
before the first archive is complete.

## Implementation Plan

- Store large appends in immutable extents and share identical bytes
  across consecutive blocks. Compare full contents. Keep small writes
  on the existing path, preserve file isolation and use no host storage.
- Keep edits private using the sparse page index. Respect headers,
  arbitrary alignment, holes, hard links, truncation, live mappings
  and the original size and allocation error checks.
- Verify repeated and distinct data over 4 GiB, partial edits and
  map writeback. Run the unmodified upstream ZIP64 tests, including
  the stored and compressed archives, on both execution targets.

## Result

The filesystem now separates immutable large appends from mutable
sparse pages. It compares all bytes before sharing the last append's
storage, copies affected pages on edit and drops the tail on truncate.
The file writer delegates reservation and transfer to one storage
function. No host files, compression-specific branches or archive changes.

The original CPython 3.14.6 test_zipfile64 passed 4 of 4 on Wasm and
native ARM64 -O3. All six modules in the focused comparison produced
identical rows, with 700 successes, 41 skips, zero failures and zero
errors. This includes ZIP, ZIP64, mmap, tempfile, struct and hmac.
The old build ran out of memory writing the stored archive on both targets.
The standalone WASI storage check appended 6,553,725,000 logical bytes
with a 29,229,056-byte memory high-water mark including prior random
operations. All 9,800 sampled reads matched a contiguous reference
buffer after 1,400 operations. The 29 packaged interpreter tests for
maps, temporary files, symlinks and sparse storage passed. Distinct
data still requires physical memory.

## Permanent regression coverage

`tests/issue-10375-python-zip64.test.ts` covers large writes, shared
storage, truncation and overflow. Run the upstream `test_zipfile64`
module to reproduce the stored-archive workload.
