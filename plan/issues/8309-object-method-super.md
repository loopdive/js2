---
id: 8309
title: "Resolve super on the live prototype of an object method's home object"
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
related: [8211, 8124, 7354]
assignee: "ttraenkler/codex"
---

# Object method super references

The standalone IR run on 9b847c5af672 (Test262 b363f29d3c43, 2026-12-21)
refuses 22 ES2015 files before object methods can bind super.

## Implementation Plan

Keep the descriptor loop in src/ir/objects/literal-descriptors.ts and
the reference operations in src/ir/objects/literal-super.ts. Reuse
analyseClosureCaptures for implicit environment slots and the ordinary
Get, Set and closure dispatcher. Remove the old blanket refusal in
source-dynamic-contracts.ts. Keep from-ast.ts smaller and share one
reference implementation for named and computed keys.

Capture the literal object at method creation. Carry it and the invocation
receiver through nested arrows. Read the current prototype on each reference.
Use the actual receiver for getters, setters and calls. Preserve computed
key evaluation, delayed key conversion, strict assignment failures and
null-base exceptions. Keep class lowering separate.

Compare all 22 files against the same main and also with PR #8296, which
supplies Object.setPrototypeOf. Exercise replacement of the home prototype,
detached calls, computed keys, strict writes and nested arrows against Node.

## Validation

On the 82 ES2015 files containing super property references, 22 passed
on 9b847c5af672 and 33 with this change. All eleven gains are verified
standalone IR. Fifteen existing syntax negatives remain frontend passes.
With #8296 at 6c6e5b2e859f applied locally, 47 pass, including all 22
previously refused object methods. These combined gains are not additive.
The remaining class cases are outside this object-literal change.

Node agreement covers borrowed calls, getters and setters, computed
built-ins, key coercion order, suspended generators, default parameters,
missing methods and strict writes. Unsupported updates, deletion and spread
calls are rejected before emission.
