---
id: 10578
title: "Python runtime: check native CPython modules on macOS and Linux ARM64"
status: in-review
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
related: [10323, 10574]
depends_on: [10574]
---

## Problem

The 64-bit ARM64 build lacks _gdbm and _tkinter. An ordinary CPython
build can succeed with missing extension modules. A successful regrtest
exit can also mask skipped modules or cases. Count the upstream inventory
and preserve native CPython results separately from direct AOT and WASI.

## Implementation plan

Extend the Linux test image with optional, source-built peers for
test_xpickle. Read the file names and SHA-256 digests from one manifest.
Verify each peer's version and pickle extension in the isolated build.
Compare CPython's case names and remaining skips with the same ARM64
interpreter using Debian's system Python alone as a peer.

Check test_builtin and test_math with CPython's verbose single-process
runner on a private terminal without output capture. For test_decimal
build a separate copy of the stock C extension with EXTRA_FUNCTIONALITY.
Check the entire original inventory across both configurations, including
duplicate doctest identifiers. Keep the default extension unchanged.

Give CPython's configure script the local GNU dbm, Tcl/Tk and OpenSSL
prefixes. Build its own C sources with Clang and the strict extension
check. Verify the same modules with the linked program. Use the original
regression runner to exercise the runtime and report per-case outcomes
including skips and unreported modules. Keep the 492-module inventory
and upstream platform conditions intact.

## Implementation and checks

Use scripts/cpython-native64/build-runtime.sh with local library prefixes.
Enable CPython's strict extension build. The macOS ARM64 build and the
linked js2 interpreter both passed the upstream check of 114 modules
(36 built-in and 78 shared). An optional ncursesw prefix adds unget_wch.

The native-suite.py driver records CPython's unmodified worker results,
checks the release inventory, and requires positive JUnit evidence for
every successful case. Five runner tests verify limits, the inventory, missing
reports, unsuccessful case types, skipped classes and two real modules.

On 3.14.6 with Clang -O3, test_dbm_gnu passed 19/19, test_curses passed
81/81 on a terminal and test_hmac passed 145/145 with large objects.
test_tcl passed 48/49 with the large-object resource enabled. Its last
case requires Windows. The separate test_socketserver run passed 27/27.
The full inventory includes platform and resource skips. This work does
not close the full Python compatibility goal.

The runtime builds in four separate configurations. The experimental
JIT uses upstream LLVM 19 for its templates. It ran 88 of the 89 C API
cases previously skipped for a disabled JIT. CPython unconditionally
skips the remaining generator case. The free-threaded interpreter ran
154 of 156 test_free_threading cases successfully. The others require
Windows and RUSAGE_THREAD. The runner reports build and runtime flags
so independent configurations remain distinguishable.

## Linux ARM64

Build the same runtime and native library with Clang 16 on Debian.
The linked interpreter passes the strict extension check with 36 built-in,
77 shared and one non-applicable module. Run as a non-root user on a
private Xvfb display without network access or host mounts. Both hosts
use the same journal. Reports include the platform, machine, ABI,
resource flags, worker limits and upstream exit code.

The loopback-only run passed 27 socketserver and 10 epoll cases. Tk 9.0.3
at 144 dpi passed all 29 cases skipped by Tk 8.6 for requiring Tk 8.7.
IDLE's sidebar wheel test still fails on X11 with Tk 9.0.3. The same
failure reproduced on stock CPython at 100, 144 and 192 dpi. Tk 9.1.0
also failed 11 ttk cases on both interpreters. Keep Tcl/Tk 8.6 as the
default and supply the 9.0.3 archives for a separate coverage run.

## Debugging and test inputs

Share the configure and strict build steps between Linux and macOS.
Use the debug ABI on both hosts and keep the Linux runtime's symbols in
shared libpython. CPython's own _testembed also needs the library path.
The first shared build failed to launch it. With the path set in the
debug container, test_embed passed 71 of 78 cases with seven skips.
All five GDB modules ran, with 56 of 57 cases passing. The original
interpreter on the same image skipped the same py-print case.

The Linux JIT ran 88 previously skipped C API cases. In a separate
macOS run with -X warn_default_encoding, 13 additional pathlib and
zipfile cases passed. Check the flags in each report before comparing.

Keep the regression data in a disposable prefix. Pin the four wheels
by hash and use the bundled pip offline in Docker. With the matching
IANA 2020a snapshot, Hypothesis and a 5 GiB limit, the original macOS
zoneinfo, math_property and binascii modules passed all 356 cases.
The older zone data is a test fixture only. It must not be used to
supply current civil time rules.

## Native statistics build selection

Forward CPYTHON_STATISTICS into the Linux link and record _statistics
when it is built into the linked interpreter. The default uses the C
extension. The Python accelerator build on Linux ARM64 with the JIT
passed the 400 statistics, 362 inspect and seven colorsys cases.
The earlier 492-module measurements used the default C extension.

## Offline codec and Unicode fixtures

Share one verified pythontest.net archive reader between the native build
and the WASI snapshot. Preserve the existing hashlib-only interface.
Use CPython's normal cache lookup and keep all platform and resource
checks. Compare the same seven modules on each target before and after
adding the Unicode and codec inputs.

Both ARM64 hosts improved from 74 to 118 of 119 reported cases. The
Wasm target improved from 72 to 116 of 119. All five codec mapping
modules passed all 42 cases. The additional passes were the named
sequences and normalization tests. The Wasm guest cannot start subprocesses.
In a separate network-isolated Linux run, test_socketserver passed 27/27
over loopback. Keep these results separate from the earlier full run.

## Linux ARM64 with the Python statistics accelerator

The JIT build with the Python statistics accelerator and Clang 16 -O3
passed all 233 cases in the same seven modules plus test_random using
one worker and a 13 GiB test budget. This includes test_issue16335 and
the two large random cases. The separate split HMAC check passed all
145 test_hmac and seven test_colorsys cases with a 9 GiB test budget.
Another 11-module run passed 2,411 of 2,519 cases with a 9 GiB budget.
test_sqlite3, test_queue, test_largefile, test_binascii and
test_threadedtempfile all completed without skips.

The optional peer build shares a single manifest between Docker input
selection and offline archive verification. With only the xpickle
resource, the four real Python versions passed 880 of 928 cases.
Compared with the same interpreter and only Debian's 3.11 peer,
660 additional cases passed and no previous pass was lost.
Enabling the CPU resource increased the four-peer result to 888 of
928, up from 222 of 232 with just Python 3.11. The 40 remaining
case skips require buffer_callback or frozendict support. Nine older
interpreters are absent, accounting for 18 additional class skips.

The 492-module run used the same compiler, the verified test data and
the system peer. CPython reported 468 passed, 19 skipped and five
resource-denied modules. Strict counting found 48,257 successes in
49,930 cases and 309 complete modules. The 43 new successes relative
to the previous Linux JIT run were 42 codec mapping cases and one
Unicode name test. All 48,214 previous successes were preserved.
The separate high-memory and cross-version runs do not contribute
to this total.

In focused runs the same interpreter passed 879/879 cases across 16
numeric and related modules. A private terminal without output capture
passed all 147 test_builtin and 89 test_math cases. The standard and
extra decimal builds passed 726 and 729 of 732 cases respectively.
Comparing the names with their occurrence counts found 723 shared
passes, three standard-only and six extra-only passes. Neither build
alone passed the complete module. These are separate measurements.

The Linux ARM64 JIT build ran all 492 selected modules with the private
locale aliases and Europe/Berlin time zone. Of 49,930 reported cases,
48,268 passed, 1,652 were skipped and ten were expected failures. All
48,257 previous passes were retained by module, case and multiplicity.
The eleven gains came from test_strptime (nine), test__locale and
test_ssl (one each). 310 modules passed in full. Nineteen skipped
modules and five denied resources remain outside the case denominator.
This measures the linked CPython runtime with two AOT modules. It does
not measure frontend coverage of arbitrary Python source.
