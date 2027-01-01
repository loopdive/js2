---
id: 10815
title: "Python runtime: integrate CPython file control, time zones and extension callbacks"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10544, 10546, 10550, 10553, 10557, 10560, 10565, 10566, 10571]
depends_on: [10471]
---

## Problem

The pending guest changes were measured separately. Each production build
replaces the same interpreter, standard library and target configuration.
The per-feature binaries cannot be installed together.

## Implementation Plan

Build one production interpreter and one threaded test interpreter from
the same sources. Keep the existing vector I/O, UUID and copy range support.
Use a shared initializer for FIFO and anonymous pipe storage and keep the
CPython file control bindings in their own build step. Check Clang callback
declarations against the linked function arities before calling guest code.

Regenerate the target settings from the resulting library. Require both the
guest memory limit and the bytecode setting in discovery when a limit is
requested. Check the original CPython tests on Wasm and native ARM64 and
the project regressions. Keep skipped and incomplete results visible.

## Integration results

The first combined run exposed zero capacity on newly opened named pipes.
Both paths now allocate channels through the same function. The regression
checks capacity across peers and the default after the final close. The
threaded stream inventory combines the two new sets of cases, 15 in total.

The production build and the threaded test build use WASI SDK 29.
The generated library check agrees with the ten updated CPython build
flags. The new reactor is 11,096,225 bytes (55,926 more). The compressed
library is 1,869,776 bytes (43,209 more), including the system TZif data.
The linker and the snapshot writer now share export decoding and encoding.

The 63 project regressions passed, as did all 15 stream checks on Wasm.
The 11-module threaded Wasm run recorded 1,225 successes from 1,629
started tests. There were 413 skip events, two expected failures and
no errors or unexpected failures. The selection remains incomplete.
The guest's wasm32 memory cannot cover three large cases of test_hmac.

A separate Linux ARM64 build with Clang 16 at -O3, js2 colorsys and
_statistics passed all 145 test_hmac and seven test_colorsys cases.
The native64.py --split-bigmem check verified the full case inventory
with a fresh worker per large case. These are native CPython results.

The shared capacity regression lives in tests/issue-10550-python-fifo.test.ts.
The extension checks in tests/issue-10120-python-extensions.test.ts cover
out-of-range and duplicate callback slots. tests/linker.test.ts and
tests/issue-10458-python-thread-snapshots.test.ts exercise the shared
export implementation. All 84 tests in the 12 project suites passed.
The native macOS ARM64 -O3 run produced the same individual reports as
Wasm for all 11 CPython modules, including every skipped test.
