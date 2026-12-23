---
id: 8219
title: "Call the exotic object conversion method with its ECMAScript hint"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7777, 7934]
assignee: "ttraenkler/codex"
---

# Honour Symbol.toPrimitive in standalone IR

The Prepared conversion chain used to stop at a present @@toPrimitive
property. Ordinary conversion also shared the default and number hints for
objects, which is observable when an exotic method receives that hint.

## Implementation Plan

- Read the well-known property once. Use ordinary conversion only for null
  and undefined. Reject non-callable methods with a realm TypeError.
- Pass the original receiver and the exact string, number or default hint
  through the realm dispatcher. Propagate abrupt completion and reject
  non-primitive results without falling back to ordinary methods.
- Keep the numeric helper for ordinary objects when the protocol cannot
  be observed. Retain the guards for unrelated unsupported protocols.

## Validation

Compare strict receiver identity, hints, inherited methods, getter and
method exceptions, nullish fallback, and invalid results with Node.
Recheck shared conversion helpers and symbol identity. Run the original
test262 harness against the parent and candidate on the ES2015 failures
mentioning Symbol.toPrimitive plus adjacent conversion controls.
