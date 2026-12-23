---
id: 8204
title: "Expose all immutable Number constants in the Prepared realm"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7350, 7561]
assignee: "ttraenkler/codex"
---

# Immutable Number properties

At 623f37c4950e0 the catalog describes all eight numeric properties but its
identity row omits EPSILON, MAX_SAFE_INTEGER and MIN_SAFE_INTEGER. This
blocks Math.round and Math.trunc before the arithmetic runs.

Use the same catalog list for the identity row and the descriptors. Preserve
the existing binding check before constant folding. Test alias reads, writes,
deletion, a shadowed parameter and the binding proof after global replacement.
Keep independent host descriptor checks for all eight values.

## Verification

On 2026-12-21 the same 73 built-ins and language files mentioning these
three properties in dot syntax went from zero passes to 15 verified passes
in standalone IR. The project classifier assigns one gain to ES5, two to
ES2015, one to ES2016 and eleven to untagged files. The remaining 46 compile
errors and 12 runtime failures are outside the scope of the catalog change.
All 29 separate passing controls stayed green. This selection is not a full
edition score.
