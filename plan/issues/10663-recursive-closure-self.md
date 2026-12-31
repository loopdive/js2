---
id: 10663
title: Reuse the current closure for an immutable recursive binding
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [10433, 10570, 10662]
---

## Problem

The closure passed to a lifted recursive function is already the value
of its immutable local declaration. Capturing a cell for the same value
costs a second allocation and an extra read. A callback can retain that
function after its invocation has ended.

## Plan

Use the current closure for a proven self edge. Forward the reference to
nested factories while preserving mutable cells. Keep private sibling
grouping after parameter specialization. In the earlier pass only handle
immutable recursive declarations about to split whose captures originate
in their own creation. Both generated bodies need the same closure when
they still use it. Derive argument mapping and dispatch from one offset.

## Validation

Compare with JavaScript on Linear and WasmGC, including a detached call,
two factory activations, callbacks, a reassigned binding and both arms
of parameter specialization. Check allocation counts on WasmGC, exact
lifted signatures and allocation accounting. Keep the cycle scheduling
change in its own issue.

## Results

The new WasmGC checks on c8a0f60c659 found four struct.new sites in the
recursive callback factory and two in the private call chain. After this
change those counts are three and one respectively. Both versions of the
callback are still present. These counts describe the generated code, not
the runtime of the TypeScript benchmark.

All 83 tests in seven targeted suites passed with IR_VERIFY_ALLOC=1,
including nested recursion, two distinct invocations, rebinding, call
signatures and the two environment suites. Type checking and lint passed.
The full native benchmark and test262 were not run in this check.
