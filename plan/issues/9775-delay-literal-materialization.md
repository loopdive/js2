---
id: 9775
title: "Materialize escaping data literals after computing their field values"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: object
goal: performance
---

# Materialize escaping data literals after computing their field values

The Prepared Redux 5.0.1 dynamic driver at 4f52b39604041 constructs a
two-property action. Conversion of the second value splits the sequence
of definitions. Both still call the ordinary descriptor implementation
even though neither value can observe the new object.

## Implementation Plan

Use the existing same-buffer literal and use analysis in
src/ir/passes/scalar-records.ts to keep initializer evaluation in order
and group definitions of a still-private object before its first escape.
Reuse the existing property table builder rather than duplicating any
backend-specific layout or descriptor logic. Verify the optimization
on both standalone backends against Node, including abrupt completion,
observer and alias controls. Inspect emitted definitions, module sizes,
and measure full dynamic operations against the same main, direct and V8.

## Result

After local record elimination stabilizes, group a remaining allocation
with its full own data definitions in a root block. Preserve the order
of evaluation and reject intermediate observations, nested allocations
and instructions without unique positions. Both standalone targets use
the same plan, including single entries and boxed numeric operands.

On Redux 5.0.1 with Node 25.9.0, O4, base 099a42d4bf039, median paired
time fell 7.39% on WasmGC and 8.29% on Linear across 64 pairs per target.
The modules grew 40 and 295 bytes. V8 remains faster. The old direct
module trapped on the first operation.

tests/issue-9775-delay-literal-materialization.test.ts checks observable
order, accessors, identity, exceptions and emitted tables.
tests/issue-8530-local-records.test.ts covers early exits and shared writes.

## Integration with shared writes

On main f4a1cc3f1c0ca the typed entry in tests/issue-8530-local-records.test.ts
failed before execution. It had a native read base but no owner to supply
the named write helper introduced in #9768. Require the same owner as a
shared computed access. Keep the existing per-kind writes otherwise.
tests/issue-9768-shared-write.test.ts also checks that eligible programs
still share the strict and sloppy helpers.
