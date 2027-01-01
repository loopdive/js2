---
id: 10560
title: "Python runtime: support CPython fcntl on guest descriptors"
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
related: [10403, 10401]
depends_on: [10471]
---

## Problem

The original test_fcntl suite cannot import the CPython fcntl extension.
Guest files and streams already support shared open descriptions, but
Python cannot use them for descriptor controls or advisory locking.

## Implementation Plan

Compile the pinned fcntlmodule.c with typed guest syscalls. Keep file
status and duplication in the descriptor table, flock ownership on the
shared open description and contention on the inode. Check lock ranges
with the single-process semantics of this guest. Use bounded buffers
for ioctl and record locks. Reuse pipe readiness and wakeup rules when
changing capacity. No host descriptors or processes enter the guest.

Check duplicates, invalid arguments, hard links, contention, final close,
pipe capacity, blocking flags, record layouts and ioctl sizes. Run the
unmodified CPython tests on Wasm and native ARM64 -O3. Compare test
identities with previous reports and verify the project checks.

## Result

The Python binding now uses typed guest controls for flags, descriptor
duplication, file locking, pipe capacity and bounded ioctl buffers. The
open description owns flock until unlock or final close. Hard links share
the conflict state. Record locks follow the process ownership model in
this private single-process filesystem. No user integer becomes a pointer.

All 33 tests across five project suites passed. So did type checking,
formatting, lint and all seven gates. The package grew by 11,403 Wasm
bytes with a byte-identical library and unchanged exported function names.
All 15 integrated stream tests passed on Wasm and native ARM64 -O3.

The same 32 official modules on each target recorded 4,265 successes in
5,334 tests with 1,069 skip events and 12 skipped modules. There were
no failures or errors. Seven new successes came from test_fcntl. No
successful test was lost. Two subprocess cases, F_NOTIFY, macOS F_GETPATH
and the minimum-page-size condition still skip. test_ioctl needs termios.

A separate single-threaded test build with six extensions recorded 90
test_ssl errors, also present on the previous single-threaded reactor.
The combined threaded runs recorded none. The test runner still reports
incomplete selections as unsuccessful.
