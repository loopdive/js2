---
id: 10542
title: "Python runtime: walk guest directories by file descriptor"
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
related: [10403, 10471, 10536]
---

## Problem

The CPython 3.14.6 WASI configuration disables fdopendir because it
failed on SDK 15. SDK 29 implements it through fd_readdir. The guest
already owns that operation, directory handles and descriptor
duplication. Python currently cannot enumerate a directory by number,
use os.fwalk or select the descriptor-based implementation of rmtree.

## Implementation Plan

Enable CPython's existing posixmodule.c directory traversal on the pinned
SDK in scripts/cpython-interpreter/build.sh. Keep the cached and clean
builds consistent. Verify ownership and reuse of open directories, links,
relative names after a rename, file type errors and cleanup when iteration
ends early. Rebuild the packaged interpreter and the threaded guest. Run
unmodified CPython os, posix, shutil and filesystem tests on both Wasm
and native ARM64 with -O3. Record changes in individual test outcomes.

## Result

Enabled the SDK's fdopendir through one build-time feature list shared
with vector I/O and socket capabilities. Both cached and fresh builds
use the same configuration. Header checks on empty, partially enabled
and existing builds were idempotent. No extra directory walker or copy
of a CPython source file is needed.

The packaged guest now passes three new regressions that failed on
80067bfe60329f. They cover renamed directories, scans larger than the
read buffer, early close, links and repeated descriptor errors. The
existing temporary-file suite also passes.

On Wasm, 16 original CPython 3.14.6 modules ran 3,787 cases. The
result was 2,828 passes, 959 skips and zero failures or errors.
Against the preceding guest with copy_file_range, 27 os, one posix and two shutil
tests became successful. CPython skips the complementary test for an
unsupported dir_fd once descriptor-based rmtree works. Four fwalk tests
still need mkfifo. The original source inventory, platform, skip
conditions and full-suite verdict rules are unchanged.
