---
id: 9997
title: "Bound object requirement workspace by one function"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8539, 9506, 9985]
---

# Bound object requirement workspace by one function

The native object operation collector built a table of definitions for
every function before inspecting any use, then copied all output rows
at once. The existing instruction census visits the two views of each
function together. Check that grouping, pair operations per function,
and finish its descriptors before moving to the next owner. Keep the
ordering of getter diagnostics after ordinary gaps and detach each
private result row in place before publication.

After validating SSA types, store dense IDs in an indexed read-only table.
Preserve insertion order and keep the original map for small or sparse
inputs. Check both memory during collection and memory retained afterward.

The regression is in `tests/issue-9997-object-owner-memory.test.ts`.

## Verification

The type check and 245/245 tests passed on be71ba27777f with this change, including sparse IDs, duplicate definitions, getter requirements, iteration order and owner joins. The three new controls also passed with Prepared validation both off and on.

A 249,600-instruction fixture reduced incremental sampled analysis memory from 55.16 to 29.67 MB and end retention from 34.78 to 29.03 MB. The timings and heap limit for a complete package are separate concerns.
