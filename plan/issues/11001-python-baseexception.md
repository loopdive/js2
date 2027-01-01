---
id: 11001
title: "Python AOT: complete the builtin exception hierarchy and validate handlers"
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
related: [10998, 10999]
---

## Problem

The original test_baseexception stops at builtins.SystemExit. The staged
hierarchy lacks four public exception classes, and ordinary except clauses
use general isinstance semantics even for invalid handlers.

## Implementation Plan

- Implement SystemExit, ReferenceError, PythonFinalizationError,
  UnicodeTranslateError and BaseException.__setstate__ in standard/exceptions.ts.
  Reuse the codec error position formatter in codec-primitives.ts.
- Compare exception class identities with the immutable builtin table.
  Validate every member of a handler tuple before matching, including
  generator handlers and except* in the existing staged evaluator.
- Compare behavior against the CPython 3.14.6 WASI guest and run the
  original test_baseexception with its exception_hierarchy.txt resource.

## Acceptance

Match the upstream test IDs on both Wasm targets and ARM64 -O3. Preserve
existing exception group, generator and codec behavior.

## Integration

The unchanged test module opens test/exception_hierarchy.txt. Issue
10972 supplies text resources to the direct runner. Without that change
the isolated branch reaches the file read and explicitly refuses it.
The 18 focused cases require no additional files and exercise invalid
handlers, Unicode messages and reentrant string attribute keys.
