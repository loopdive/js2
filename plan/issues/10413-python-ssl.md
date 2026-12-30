---
id: 10413
title: "Python runtime: use CPython's _ssl module for offline TLS and certificate handling"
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
related: [10120, 10323]
depends_on: [10410]
---

## Problem

The guest ships a private _ssl.py that raises when creating any context.
Even consumers that only need certificate inspection or TLS over memory
buffers cannot use the original Python ssl library. On both Wasm and native
ARM64 the official CPython 3.14.6 test_ssl has 17 passes, 138 errors and
three assertion failures. test_sax and test_site each have an error.

## Implementation Plan

- Reuse the pinned and verified OpenSSL build in scripts/cpython-interpreter/build.sh.
  Compile static libssl and CPython's Modules/_ssl.c. The no-sock build has
  no SSL_set_fd. In a temporary copy reject that operation with an explicit
  error. Keep CPython's checks, certificate verification and memory BIO
  path intact. Keep the guest offline and add no host interfaces.
- Register the module in program.c, remove the last stub and its packaging
  loop from library.mjs. Compare the other packaged files and Wasm ABI.
  Update the extension test to check the actual network boundary. Keep
  test extensions reproducible across work directories when comparing
  the two builds by using source-relative names in C diagnostics.
- Add tests for default verification, memory BIOs, malformed certificate
  data and unsupported sockets. Run the original test_ssl, test_sax,
  test_site, test_hashlib and test_hmac on both targets and compare all
  successful case IDs across the measured regression set. Record any
  skips, errors and remaining platform restrictions.

## Result

The guest now uses CPython 3.14.6 Modules/_ssl.c and static OpenSSL
3.5.7 libssl. The build substitutes a checked error for SSL_set_fd
in a temporary source copy. Memory BIOs, certificate verification and
the default hostname checks use the upstream implementation. The
guest has no host network or host trust store. Removing the private
_ssl.py also removes the special handling of extra library files.

The shipped interpreter grew from 9,894,566 to 10,576,121 bytes.
Its three imports, 4,067 export names and kinds, and 3,731 exported
function signatures are unchanged. The minimum memory grew from 313 to
316 pages and the table from 12,665 to 13,566 entries. All 544 retained
library files are unchanged. In a separate work directory all five
test extensions rebuilt byte for byte. Matching CPython's build time
via SOURCE_DATE_EPOCH also reproduced the test interpreter byte for byte.

Both the shipped interpreter and the build with five C test extensions
ran the original CPython tests on Wasm and native ARM64 macOS at -O3.
Both use 32-bit WASI. For the commands in tests/dogfood/cpython/README.md
use --target both and --hashlib-data with the five modules below.
Run again with --test-modules pointing at the test build directory.

| Module | Previous passes | Passes per target | Skips | Errors |
| --- | ---: | ---: | ---: | ---: |
| test_ssl | 17 | 72 | 19 | 108 |
| test_sax | 185 | 186 | 0 | 0 |
| test_site | 18 | 18 | 24 | 1 |
| test_hashlib | 79 | 79 | 3 | 0 |
| test_hmac | 142 | 142 | 3 | 0 |

All 108 test_ssl errors report unsupported sockets. The test_site
error involves getaddrinfo. No assertion failed in the five modules.
A separate client and server exchanged data using verified TLS 1.3
over memory BIOs with CPython's certificate fixtures. Both targets
rejected an unrelated hostname and a certificate without a trust anchor.

Of 492 available modules, the 76 compared on each target retained all
11,039 previous successes. 11,095 cases passed in 13,497 started tests.
One assertion failure, 135 errors, 2,319 skip events including subtests
and one module import error remain. The runner correctly exits 1.
The local regression run passed 136 tests in 20 files with one
Linux x64-only skip.
