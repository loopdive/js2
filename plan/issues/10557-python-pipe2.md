---
id: 10557
title: "Python runtime: create nonblocking guest pipes with os.pipe2"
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
related: [10403]
depends_on: [10471]
---

## Problem

The guest can create a pipe but cannot request nonblocking I/O on both
ends in the same operation. The original CPython test_posix module skips
test_pipe2 and test_pipe2_c_limits on each target.

## Implementation Plan

Use one allocation path for the existing C pipe and the new pipe2.
In scripts/cpython-interpreter/files.c check flags and set the initial
descriptor flags on both ends before publishing them under the lock.
Use the WASI SDK definitions of O_NONBLOCK and O_CLOEXEC. The guest has
no descriptor inheritance. Expose both calls to CPython's original
posixmodule.c and C extensions in scripts/cpython-interpreter/build.sh.

Test both modes, invalid flags, backpressure, duplicates, EOF, ordinary
pipe behavior and errors. Run the unmodified CPython tests on Wasm and
native ARM64 -O3. Compare identities with the previous run. Measure the
package size and verify the exported C signatures and project gates.

## Result

The guest now exposes the unmodified posixmodule.c pipe2 entry point.
The existing pipe delegates to the same allocator. O_NONBLOCK reaches
both descriptions before publication. O_CLOEXEC is zero in this SDK,
which has no descriptor inheritance. Unsupported bits fail with EINVAL
before the output array or the descriptor table changes. A shared
guest_function helper updates the C and C++ declarations in cached
builds.

All three project regressions failed on the old package and pass on
the new one. An independent Clang extension verified both C imports,
unchanged outputs on error, F_GETFL on both ends, EAGAIN, transfer and
EOF. The unthreaded Wasm reactor grew 489 bytes and the compressed
library grew 115 bytes. Of 548 files only the HAVE_PIPE2 value in
sysconfig changed.

All 31 tests in five local suites passed. Type checking, formatting,
lint and all seven project gates passed. The unthreaded test build with
six original CPython extensions passed 1,237 of 1,665 tests across nine
modules. There were 428 skip events and no failures or errors. That
run used the test reactor because _testcapi imports __assert_fail and
raise, which are absent from the package used for applications.

The integrated threaded build on Wasm and native ARM64 -O3 produced
identical results for twelve modules. Both gained the two test_posix
cases and lost no success. Each had 1,296 successes out of 1,722 runs,
426 skip events, two module skips and no failures or errors.
The nine C test modules remained byte-identical. Only the
HAVE_PIPE2 entry changed among 1,785 decoded library files. The extra
function was the only change in the set of exported functions.

An interleaved Wasm comparison of ordinary pipe creation, transfer and
close used 1,000 round trips per sample and 24 samples per build after
two warm-ups. Median elapsed time was 146.75 ms before and 125.55 ms
after. The ranges overlapped widely under load. This does not establish
a speed change.
