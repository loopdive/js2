---
id: 8243
title: "Throw for reads of uninitialized lexical bindings inside eval"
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
related: [7363, 8134, 8242]
assignee: "ttraenkler/codex"
---


## Problem

The fresh lexical environment exists before the first statement of an eval runs.
A read of a later lexical binding therefore throws even under `typeof` and even
when a binding of the same name already exists outside the evaluation.

## Resolution

Extend the private eval receipt with the proven outcome of the first read.
Require an inert prefix and validate the entire lexical declaration list before
accepting the read. Keep early syntax errors separate. These texts cannot observe
the caller's receiver. Emit the realm ReferenceError only at the reached call.
Leave effectful prefixes and unknown outer names to general evaluation.

## Verification

- Compare direct and indirect eval with Node for let, const and class, shadowing,
  unexecuted sites and caught error identity. Reject ambiguous and invalid texts.
- On 2661cff8a0d33 with Test262 b363f29d3c43 the direct and indirect lexical
  environment subset moves from 6 to 12 of 14. Six ES2015 cases gain verified
  standalone IR passes. Two outer-environment lookups remain.
