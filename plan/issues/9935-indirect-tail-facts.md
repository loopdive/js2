---
id: 9935
title: "Include indirect tail exits in Prepared reference analysis"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
---

## Implementation Plan

A table tail call can return a different reference and write through a
shared argument. A later caller must account for both observations even
if the other arm of the callee returns a constant null.

Classify table tail calls once in src/wasm/model/instruction-walk.ts.
Reuse the existing terminal call and unknown write handling in
src/backend/wasmgc/program/local-reference-facts.ts. Preserve known direct
call summaries. Do not introduce a second effect walker.

Exercise ordinary and tail calls through a table and a shared conditional
arm in tests/prepared-local-reference-facts.test.ts. Compare before and
after execution for both branch directions. Check the other users of the
shared predicate and verify the full Prepared Acorn build remains unchanged.

## Result

Table tail exits now participate in both the return inventory and the
reference scanner. The call graph reuses the shared tail predicate for
unresolved calls after handling direct calls. Source line count across
the two production files grows by one line.

Both reachable branches in the shared fixture return a non-null record
and clear a previously observed field. Removing the write or result rule
alone changes the single-arm result from -1 to 0. Removing shared exit
recognition gives 1 on both taken branches. The ordinary call control
passes in each variant. All 130 tests in five focused suites passed
with the fix, as did type checking.

The full standalone Acorn 8.16.0 benchmark modules were byte-identical
to the base before optimization, after O3 and with profile feedback.
The benchmark does not exercise this table tail exit. The new execution
tests establish the behavior on neutral modules. Separate outlining
and invocation-context transformations were outside this change.
