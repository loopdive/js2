---
id: 10404
title: "Python runtime: build CPython's original mmap module against guest storage"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10120, 10153, 10323, 10375]
depends_on: [10403]
---

## Problem

The guest ships a Python placeholder that rejects every mmap request.
CPython 3.14.6 test_mmap recorded 38 errors in the inventory run. The
original C module already implements the buffer protocol, slicing, access
checks, context managers and exported view lifetime. It needs storage
operations for Wasm and native ARM64.

## Implementation Plan

- Compile the pinned release's Modules/mmapmodule.c in build.sh and
  register its initializer in program.c. Retire the placeholder and keep
  all original CPython tests unchanged.
- Implement anonymous, private and shared mappings in the existing guest
  filesystem. No host files, descriptor leaks or new host imports. Preserve
  shared writes, offsets, descriptor access checks and mapping lifetime
  across close, unlink and hard links. Keep exported memory stable while
  files grow and avoid materializing sparse holes before a mapped range.
  Document limitations of a single linear memory.
- Update the existing extension check and add tests in
  tests/issue-10404-python-memory-maps.test.ts. Run the official
  test_mmap suite on Wasm and native ARM64. Compare the previously
  successful file, extension and runtime test IDs on both targets.
  Count skips, errors and timeouts separately.

## Result

The unmodified CPython 3.14.6 Modules/mmapmodule.c now supplies the
built-in module. Its local build checks the descriptor at ftruncate and
defers the size change until mremap can install the new buffer. Existing
inode storage handles ordinary reads, writes and sparse backing. The
private Python stub is gone. The other 545 packaged entries are identical.

All 40 runnable upstream test_mmap cases pass on Wasm and native ARM64,
up from 2 passes and 38 errors. 11 skip events remain, down from 12. The
comparison against all 65 previously measured modules retained every
successful case. The combined 66 modules have 10,502 passes in 12,732
started cases per target, with no errors or assertion failures. There
are 2,254 skip events including subtests. The runner correctly exits 1.

All 98 project tests in 15 suites passed. Additional regressions cover
live exports, aliasing through hard links, overlapping transfers, a
rejected resize, preserving existing bytes on growth, unchanged timestamps,
and sparse offsets above 4 GiB. The production interpreter grew by 13,703
bytes. Fixed or executable memory and partly overlapping ranges requiring
relocation of a live view remain unsupported.
