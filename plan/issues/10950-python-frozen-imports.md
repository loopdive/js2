---
id: 10950
title: "Python AOT: honor CPython frozen import settings and module aliases"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10945]
---

## Problem

The standard import helper uses _imp._override_frozen_modules_for_tests
to separate frozen code from source imports. test_stat and test_bisect
stop before discovery. Cached and newly imported package members must
retain the loader chosen for each module.

## Implementation Plan

Derive the frozen table and aliases from CPython 3.14.6 Python/frozen.c.
Use the original sources for frozen modules on the direct IR path. Keep
the bootstrap entries active when freezing is disabled. Compare discovery,
module identities and original unittest IDs on both direct backends against
the bundled WASI guest, without modifying tests or skip policy.

## Implementation and verification

Freeze the loader choice when importing and build the spec on first
access to avoid recursing into importlib during startup. The generated
registry and original alias sources share the pin in Python/frozen.c.
Interpreter-local state survives removing _imp from sys.modules. Restore
print's sys.stdout lookup for captured module output and preserve direct
writes to the original stream.

The strict test:cpython:aot driver matches all three test_frozen IDs and
all 72 test_abc IDs on linear and WasmGC, both alone and on the combined
Python tree. On the combined tree test_stat runs 22 cases, with eight
passes and 14 skips. Its pure Python class matches the reference. The
_stat extension is still unavailable, and raw frozen bytecode requests
are explicitly refused. Six native ARM64 -O3 probes matched 1,981 bytes
of output from the reference guest.
