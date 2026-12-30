---
id: 10592
title: Direct calls through a named expression's own binding
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

On 2026-12-30 the captured walk fixture on main a2237f4859 returned the
right value but its emitted body had no direct call to make__closure_0.
Isolate the named-expression proof from the Bun lane's 913ff1065a
with its two original tests. Check a reference in the function body
against the expression's own name and retain the existing call contract.
Pass through the closure, including values shared by different invocations.
Keep parameter initializers, nested callers, dynamic scopes, observable
receivers and arguments on the ordinary path. Share the enclosing-body
lookup between the scope check and the immutable binding check.

Compare generated programs against that main build, Node and compiled
Bun on fast-deep-equal and a recursive tree using two captured offsets.
Keep recursive base cases, profile hints and property reads unchanged.

## Measurement

Two series of 16 groups in opposite orders on Apple Silicon. A group
runs four fresh processes, rotating their order. Each process warms up
1,000 calls and checks both answers. The timed loop excludes startup.
The three fast-deep-equal 3.1.3 inputs were prepared pairs of records
and fresh right records (200k each), and arrays (400k). With Node 24.24.0
and Bun 1.5.0 compiled, both were faster on all three. The native build
with direct recursive calls beat a2237f4859 in 27, 26 and 27 groups.
The median paired reductions were 4.11%, 2.82% and 6.66%. A separate
400k-call tree fixture with two captured offsets won in 31 groups
with a median 7.68% reduction. No profile training.

## Verification

With main a15157fce0 all eight compiled text sections still match the
timed builds. The 125 tests for 9360, 9742, 10573 and the named recursion
fixture pass with intermediate allocation checks. After review the
negative cases inspect the actual caller in WAT and verify a dynamic name
shadowed by a parameter eval. A separate control creating a function
inside the eval text traps on both main and the change. The passing case
assigns an existing function in the eval.
