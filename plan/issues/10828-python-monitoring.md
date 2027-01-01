---
id: 10828
title: "Python AOT: sys.monitoring events, tool ownership and line callbacks"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10623]
---

## Problem

The unmodified CPython 3.14.6 test_listcomps, test_setcomps and
test_itertools all import doctest, which imports pdb and then bdb.
The bdb class bodies read sys.monitoring.events during import.
The direct evaluator refuses this attribute before discovering any tests.

## Implementation Plan

Use Include/cpython/monitoring.h and Python/instrumentation.c as the
reference for event masks, tool IDs and callback registration. Construct
the module on demand and keep each evaluator's registrations private.
Exercise callbacks on actual staged function statements including loop
edges. Keep unsupported execution events explicit. Compare against
the WASI interpreter and rerun the original imports and direct suites.
Do not classify import progress or selected cases as complete modules.

## Result

The staged evaluator now creates sys.monitoring on first access, keeps
registrations per evaluator and delivers local LINE events on ordinary
functions. The shared loop body reports back edges on normal completion
and continue. Clear and free invalidate settings by owner. DISABLE applies
per tool and site until restart_events. Global masks are inspectable.
Global callbacks, other local events and suspension are explicitly refused.

## Verification

- tests/issue-10828-python-monitoring.test.ts covers both standalone backends.
- Eight differential scripts per backend matched the CPython 3.14.6 WASI
  guest, including invalid arguments, cleared IDs, loops and callback order.
- Direct AOT passed the same 396 test IDs in 27 complete CPython modules
  on each of Linear and WasmGC, with no skipped cases.
- Unmodified bdb loads all 11 event mappings. test_monitoring, test_listcomps,
  test_setcomps and test_itertools still stop at the missing _opcode module
  imported by dis. These imports count as zero additional passes.
