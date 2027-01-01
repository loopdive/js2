---
id: 10553
title: "Python runtime: support extended attributes on guest files"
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
related: [10401, 10403, 10323]
depends_on: [10471]
---

## Problem

The CPython 3.14.6 guest lacks os.getxattr, setxattr, removexattr and
listxattr. Both integrated runs on December 30 skipped 12 tests in
test_os, test_pathlib and test_shutil for missing extended attributes.
Other eligibility conditions can still apply when the API is present.

## Implementation Plan

- Compile the original posixmodule.c entry points through build.sh. Keep
  CPython's source, discovery, platform identity and skip rules unchanged.
- Keep byte values and their names on a guest inode. Reuse the descriptor
  lock, metadata lookup and path resolution from modes.c for the file,
  symlink and descriptor interfaces. Release storage at the same time as
  the file contents. Respect the read-only library and avoid host access.
- Share operations in xattr.c and use the same declaration header for the
  interpreter and compiled extensions. Keep the empty case allocation-free.
- Exercise create and replace, binary and empty values, missing fields,
  errors, deletion, hard links and descriptor lifetime, symlinks, directory
  paths and copy operations. Measure the three unchanged upstream modules
  on Wasm and native ARM64 -O3 with threads. Compare test identities, check
  adjacent file APIs, package size and the existing project gates.

## Result

The guest now supports extended attributes on private files, directories
and symlinks. All twelve C entry points share inode storage, one lookup
and the descriptor lock. File descriptors keep that inode alive after
unlink. A failed replacement leaves the old value intact. The original
posixmodule.c exposes the Python API. The WASI SDK has no ENODATA macro,
so the guest uses the same value as its C++ headers.

In the 17-module threaded comparison, Wasm and native ARM64 -O3 each
went from 3,575 to 3,586 successes out of 4,580 tests. None were lost.
The gains were in test_os (3), test_pathlib (6) and test_shutil (2).
There were 994 skip events and no failures or errors. One symlink test
also requires CAP_DAC_OVERRIDE. No platform or skip rule was changed.
The unthreaded package gained the same eleven successes in eight
modules, reaching 1,512 of 2,435 with 923 skip events.

Five project suites passed all 34 tests. An extension exercised the four
descriptor operations, binary data, lengths, ERANGE and ENODATA. Verified
all twelve exported symbols, C and C++ declarations, type checking,
formatting, lint and the seven repository gates. The reactor grew by
8,297 bytes. The library shrank by 277 bytes and the only decoded
change was HAVE_SYS_XATTR_H in sysconfig.
