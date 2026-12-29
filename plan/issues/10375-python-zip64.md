---
id: 10375
title: "Python runtime: support sparse temporary files and ZIP64 offsets"
status: done
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: python
goal: npm-library-support
related: [10153, 10323, 10334, 10357]
depends_on: [10368]
---

## Problem

The guest's offsets are 64-bit, but it allocates a single contiguous
buffer through the end of each write. Both upstream zipimport ZIP64 cases
fail when writing past 4 GiB, even with a few kilobytes of actual content.

## Implementation Plan

- Separate the logical length on each inode from the allocated storage.
  Keep ordinary reads and writes contiguous. Store distant writes in
  pages and synthesize zeros for holes without allocating the gap.
- Keep seek, append, truncate, hard links and cleanup consistent. Check
  overflow before arithmetic. Preserve the compiler's contiguous views.
- Compare the original CPython tests on Wasm and native, including
  zipimport, zipfile and guest filesystem regressions.

## Result

The guest now stores the logical file size independently of its contiguous
prefix. Distant writes reserve only touched 4 KiB pages. File descriptors
and hard links share the pages until the last reference is gone.

Both original `testZip64LargeFile` cases now pass in CPython 3.14.6 on
Wasm and native ARM64. Across the same 25 official modules, each target
went from 5,251 to 5,253 successes in 6,750 tests. No previously passing
case was lost. There were no failures or errors. The runner still reports
an incomplete selection with 1,503 skip events including subtests.

All 64 project tests in 10 related files passed. The four regression
programs produced identical output on the production Wasm and native
builds. Recompiling the built-in extensions and relinking the interpreter
reproduced both checked-in artifacts byte for byte.

## Performance follow-up, 2026-12-29

Review showed that pre-sizing a file sent sequential writes through a
linked list of sparse pages. Each operation walked the list from its
start. Sequential writes now grow the contiguous prefix on demand.
Newly visible bytes stay zero. A sorted page index locates distant data
by binary search, including when a write fills several holes at once.

In 11 alternating Wasm runs of 2,048 transfers of 4 KiB, median write
and read times after pre-sizing 8 MiB were 0.476 and 0.239 ms before
sparse file support, 15.319 and 8.713 ms with the list, and 0.429 and
0.250 ms with the fix. At an 8 GiB offset the medians went from 18.947
and 7.830 ms to 0.675 and 0.433 ms.

All six storage tests passed, including interleaved writes, truncation
and regrowth. The sanitizers checked 45,000 randomized operations and
116 injected allocation failures. Repeating the 25 official modules on
both targets preserved the counts and all successful test IDs above.
