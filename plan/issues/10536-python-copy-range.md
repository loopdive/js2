---
id: 10536
title: "Python runtime: copy file ranges between private guest descriptors"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10403, 10404, 10471, 10531]
---

## Problem

The CPython 3.14.6 WASI build has no copy_file_range. Three os
cases and fourteen shutil cases skip because the API is missing.
Programs cannot request a positioned copy without manually moving
data through Python buffers.

## Implementation Plan

Enable CPython's existing os.copy_file_range binding in build.sh.
Use the guest descriptor table in files.c, with a separate bounded
transfer in copy-range.c that reuses the guest's positioned I/O and
therefore its sparse storage and mmap semantics. Explicit offsets must
leave shared file positions intact. Check rights, append mode, hard
links, holes, negative offsets and offset overflow before writing.
Verify the original test_os and test_shutil runs on Wasm and native
ARM64 -O3 and exercise the packaged version independently.

## Result

Enabled the original CPython posixmodule.c binding and exported the
function for guest C extensions. The descriptor table now shares one
access check between range copies, pread and pwrite. The transfer uses
positioned guest I/O with a 128 KiB bound. It checks aliasing before
taking a shorter chunk. The file layer retains its existing timestamp,
sparse storage and mapping rules.

The packaged guest passed 16 tests across file ranges, mappings and
ZIP64. A separately compiled C extension resolved the function and
verified explicit offsets and shared positions. On Wasm and native
ARM64 -O3 the original test_os and test_shutil gained 3 and 14 passes
respectively. The eleven-module selection with tzdata 2020.1 passed
1,000 cases and reported 506 skips, with no failures or errors. The
upstream skips still prevent a complete verdict.
