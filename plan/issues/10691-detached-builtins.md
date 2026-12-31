---
id: 10691
title: Test constructors and receiver-independent functions early in indirect calls
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [7557, 8142, 8455, 9967]
assignee: ttraenkler/codex-astra-builtins
---

## Implementation Plan

Use existing constructor and receiver metadata to order the identity
tests in the shared built-in caller in dynamic-builtin-call.ts. Keep
the source survey and its catalog in their original order. Reuse
the existing shared function for each algorithm and the existing
branch builder. The change must not add calls, tests or state to
the emitted program. Keep the special cases for proxies, variable
arguments and function methods in place.

Check that the emitted caller reaches constructors and functions
that do not read their receiver before ordinary methods. Compare
mixed indirect calls, bound functions, proxies and cross-realm
calls with the existing reference checks. Measure complete programs
on all three outputs from the same translation.

## Verification

The new check of the emitted order fails on 1448593fee and passes
after the change. The four obsolete abort expectations also failed
on 1448593fee. Check the returned values instead. The focused runs
cover 163 tests across ten files, including inherited methods,
proxies, bound calls, variable arguments and multiple realms.
Type checking and the size and export checks passed.

For the complete Lodash program, eight pairs from fresh processes
gave second-call medians of 552 to 445.5 ms for native, 577.5 to
493 ms for linear memory and 1152 to 899.5 ms for managed memory.
All three outputs came from one compilation per revision without
training. All eight pairs improved for each output. This is a
tradeoff for calls through a variable holding a prototype method.
The other programs do not show the same gain.
