---
id: 10410
title: "Python runtime: build CPython's _hashlib with OpenSSL for Wasm and native"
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
related: [10120, 10153, 10323]
depends_on: [10404, 10408]
---

## Problem

The guest omits _hashlib. The official CPython 3.14.6 test_hmac run on
Wasm and ARM64 at -O3 has 90 successes and 52 skips. Of these skips, 50
require OpenSSL. The guest also lacks the OpenSSL bindings tested by
test_hashlib. The original C module can use the same libcrypto on both
targets. The existing production interpreter weighs 8,135,368 bytes.

## Implementation Plan

- Use verified_source in scripts/cpython-interpreter/build.sh to check
  CPython's pinned OpenSSL release before extracting it. Build a static
  libcrypto with WASI SDK 29, the existing single-threaded guest ABI and
  no host library discovery. Keep the existing guest import boundary.
- Compile the unmodified Modules/_hashopenssl.c and register its initializer
  in js2_start. Collect the built-ins in a checked PyImport_ExtendInittab
  call and reject caches with absolute source paths. Check the entropy
  boundary in system.c. Include upstream
  attribution and rebuild the distribution and the test interpreter.
- Let scripts/check-cpython.mjs supply CPython's eight upstream hashlib
  data files in its ordinary test/data cache. Verify the separate directory
  with the same path and byte digest check as Lib in snapshot.mjs. Record
  whether it was supplied in the report. Leave upstream files unchanged.
- Exercise the built-in module through hashlib, hmac and the C/Python
  boundary in tests/issue-10410-python-hashlib.test.ts. Run both official
  modules unmodified on Wasm and native ARM64 -O3. Compare successful
  IDs, errors and remaining skips across the measured regression set.
  Measure output size and check for host paths and extra imports.

## Result

CPython's original Modules/_hashopenssl.c and static OpenSSL 3.5.7
libcrypto supply _hashlib. The build reuses verified_source, compiles
the generic 32-bit implementation with WASI locks and keeps the existing
guest ABI. Only libcrypto is linked. The offline _ssl interface is
unchanged. One checked PyImport_ExtendInittab call registers all eight
built-ins. When the embedder cannot supply entropy, getentropy fails.

The production interpreter grew from 8,135,368 to 9,894,566 bytes.
Its three host imports, 4,067 exports and packed Python library stayed
unchanged. The build now configures from a relative path and rejects
older Makefiles which would embed local source paths in the guest.

The runner optionally loads the Python project's eight verified
hashlib files into the standard test/data cache. Both trees use one
path and content check. The original 2,411 Lib files remain unchanged.
An empty cache and a cache with an extra byte were both rejected.

On Wasm and native ARM64 macOS with Apple Clang 21 at -O3, the shipped
interpreter and the separate five-extension test build agree.

| CPython 3.14.6 module | Before | With libcrypto and cached fixtures | Remaining skips |
| --- | ---: | ---: | ---: |
| test_hmac | 90 | 142 | 3 |
| test_hashlib | 68 | 79 | 3 |

All 227 discovered cases started. Neither module reports an assertion
failure or an error. Three HMAC cases require 8 GiB, two hashlib cases
require a larger address space and one needs thread creation. Both
targets still have a 32-bit WASI guest. Without the fixtures test_hashlib
passes 71 cases and skips eight more. The runner correctly exits 1.

Across 76 selected modules on each target, all 10,976 previous successes
are preserved. With the verified data there are 11,039 successes in
13,497 started cases. The previous four failures, 166 errors and one
module import error remain. This is a subset of 492 available modules.
The local regression run had 133 successes and one Linux x64-only skip.

Use the commands under “Offline data for test_hashlib” in
tests/dogfood/cpython/README.md to reproduce both targets. Run the same
command with --test-modules pointing at the separate test build to check
the extension configuration.
