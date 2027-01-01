---
id: 10550
title: "Python runtime: support named pipes and os.mkfifo in the guest"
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
related: [10403, 10471, 10542]
---

## Problem

The guest supports anonymous pipes. CPython 3.14.6 cannot create named
pipes in its private filesystem. This skips 23 tests in glob, logging,
os, pathlib, posix, shutil and stat. File type detection alone would
leave real readers and writers unable to exchange data.

## Implementation Plan

Enable CPython's original os.mkfifo and its dir_fd argument in build.sh.
Use modes.c and files.c for relative paths, the guest umask, metadata and
read-only checks. Reuse the existing pipe transfer and wait functions.
Bind a channel to the inode for the lifetime of the open descriptions.
Account for multiple peers and dup. Keep remaining descriptors usable
after unlink. In a threaded guest, wait for the other end without holding
the descriptor lock. Reject a wait that cannot complete in a single thread.

Test permission bits, invalid paths, symlinks, hard links, nonblocking
and blocking access, one-way and two-way opens, EOF, EPIPE, descriptor
reuse and independent lifetimes. Run the unchanged affected CPython
modules in Wasm and native ARM64 -O3, compare IDs to the prior guest
and report remaining gaps. Measure the packaged size delta.

## Result

Named pipes reuse the guest inode, the 64 KiB pipe buffer and the
existing transfer, polling and wakeup code. The channel survives hard
links, renames, unlink and descriptor duplication. A waiting open pins
a directory entry. It checks the descriptor table again after waking.
A connection counter recognizes a peer that connected and closed
before a waiter reacquired the guest lock. One helper selects the
anonymous or named inode for timestamps and descriptor metadata.

The three cases in tests/issue-10550-python-fifo.test.ts initially failed
because os.mkfifo was absent. All 32 tests in five local suites now pass.
The production reactor grows 1,971 bytes and its compressed library shrinks
by 79 bytes. In the single-threaded package the seven affected modules
gain 18 passes and lose none. One newly enabled logging test starts a
second thread and reports "can't start new thread" in that build.
Nonblocking FIFOs work there. A blocking open with no possible peer
returns EDEADLK. The threaded tests cover blocking reads and writes.

With --threads and all nine C test modules, 15 unmodified CPython
modules on Wasm and native ARM64 -O3 produced 3,258 passes from 4,293
started tests. No earlier pass was lost. All 23 tests previously skipped
for mkfifo passed, including the logging test and the four fwalk cases.
The remaining 1,035 skip events and two module-level skips keep the
runner's exit status at 1. There were no failures or errors.
Both targets also passed the 13 separate guest stream checks in
tests/dogfood/cpython/streams.py, including the complete 100,000-byte
transfer across multiple short writes.
