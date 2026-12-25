---
id: 9342
title: "Prepared IR path: a write of a built-in's bare name"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9149]
assignee: "ttraenkler/npm-corpus"
---

# `BigInt = f` in a module was refused

fraction.js sets a missing `BigInt` itself: `if (typeof BigInt === "undefined") BigInt = function (n) { ... }`. The names a
script declares and `globalThis.Map = f` already replaced a property of the global object; a bare name nothing declares
did not.

## Implementation Plan

- `src/ir/realm/builtin-global-binding.ts`: a built-in that a write replaces is read from the global object when the read
  runs, as one that a key of the global object replaces.
- `src/ir/functions/function-object-lowering.ts`: `namesGlobalProperty` answers for a read, as before, and now
  for the assignment, the compound assignment and `++`, which each asked for a script's variable alone. The write throws where the property is gone, as in strict code.

Not covered, refused as before: a name the realm does not hold as a constructor or namespace (`isNaN = f`), a write in
the body of a `with`, and a name another module of the program declares for itself.

Acceptance: `tests/issue-9342-write-of-builtin-name.test.ts` agrees with Node.
Code quality: one predicate in place of the conditions of a read and three writes.
