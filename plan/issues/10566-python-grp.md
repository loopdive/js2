---
id: 10566
title: "Python runtime: support guest groups in CPython grp and stat"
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
related: [10401]
depends_on: [10471]
---

## Problem

The guest omits grp and group identity. Applications using Path.group()
or the standard group database cannot resolve the owner group of a file.

## Implementation Plan

Build the original Modules/grpmodule.c. Give the guest process a stable
unprivileged primary group and identify packaged objects separately.
Use the same identity for path and descriptor stat, links, directories
and private streams. Support name, numeric and enumeration lookups
without inspecting host accounts. The guest cannot change groups or
assume another user identity. Keep user lookup and process execution
unavailable on WASI.

Verify the original test_grp and dependent stdlib modules on Wasm and
native ARM64 -O3. Compare individual test identities, packaged library
and build metadata. Keep the WASI netrc security expectations intact.

## Result

The original grp module uses a private database for the packaged and
guest groups. getgid and getegid return the guest group. Path and file
descriptor queries use a shared metadata translation. Only the guest
controls the group list. No user database or setgid operation was added.

All three new tests first failed with a missing module. After the change
48 tests in eight suites, the seven gates, formatting, lint and type
checking passed. A Clang-built extension linked all seven public calls.
An unpacked library comparison found only the five new feature flags.

All three official test_grp cases pass on Wasm and native ARM64 -O3.
The same 20 modules produced 3,505 successes in 4,498 test runs, 993
skips and three module skips on each target. There were no errors,
failures or previously successful cases lost. The original WASI netrc
security expectation still passes. The original pathlib group tests
import pwd and grp together and remain skipped without pwd.
