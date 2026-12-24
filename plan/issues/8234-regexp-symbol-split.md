---
id: 8234
title: "Expose RegExp prototype split through the well-known symbol"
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
related: [7826, 8108, 8233]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Expose the native RegExp splitter in standalone IR

The realm omitted RegExp.prototype[Symbol.split]. Install the symbol-keyed method with its standard name and length and dispatch by actual identity. Depend on #8233 for the live String split protocol.

Check the receiver and convert the subject before species lookup. Share SpeciesConstructor with Promise while keeping its default intact. Propagate abrupt completion and reject invalid species. Use the private sticky matcher for native patterns and check the protocol again after limit conversion. Custom constructors, non-native matchers and invalidated protocol assumptions remain unsupported.

## Implementation Plan

Keep the native symbol operation in `src/ir/program/dynamic-regexp-split.ts` and the realm registration in the existing catalog. Share `argumentString`, `speciesConstructor`, `ownProtocol` and the String splitter’s `splitLimit` conversion. Each operation stays at its observable position. The quality criterion is one implementation of the omitted or undefined split limit and one species resolver for Promise, ArrayBuffer and RegExp. A limit conversion that changes the matcher must invalidate the second guard before native execution.

## Verification

- 29 tests passed across the new controls and the String split, RegExp dispatch, RegExp realm and Promise suites.
- On ea766f19e88d4 with #8318, 27 of 61 selected Test262 cases passed with this change. All nine prior passes remained and 18 ES2015 cases gained verified IR passes. Adding #8304 brings the same selection to 28. These are focused results on Test262 b363f29d3c43.
