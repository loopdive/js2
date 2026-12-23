---
id: 8231
title: "Expose the live TypedArray prototype name accessor"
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
related: [7978, 7934]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---


# TypedArray prototype name accessor

The Standalone IR realm knew the display tag for a typed array but did not
expose the shared Symbol.toStringTag accessor. All nine ES2015 cases in
the TypedArray prototype Symbol.toStringTag directory failed on ea766f19e88d4
with Test262 b363f29d3c43.

## Implementation

- Seed a configurable, non-enumerable accessor with no setter. Its getter
  reads the receiver's internal element kind even after detachment and
  returns undefined for receivers without that slot.
- After deletion, accept a missing configurable Symbol only for the exact
  partial singleton and key that the realm seeded. Other missing keys keep
  their existing validation.
- When Symbols are observable, Object.prototype.toString reads the live tag
  once on a typed array. A non-string result uses the Object builtin tag.

## Verification

Replay all nine cases through the verified Standalone IR runner. Compare
borrowed access, descriptors, deletion, replacement, receiver identity,
getter count and a non-string shadow with Node in a fresh realm.
