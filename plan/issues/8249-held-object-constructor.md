---
id: 8249
title: "Dispatch the held Object constructor by its realm identity"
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
related: [8142, 8135]
assignee: "ttraenkler/codex"
---

# Dispatch Object through values

ES5 S15.2.4.1_A1_T2.js calls new through Object.prototype.constructor.
The Prepared constructor dispatcher covered the wrapper constructors
but could not dispatch Object itself. Object can also reach the generic
caller through an alias or a with environment.

## Implementation

- Include Object in the existing identity-based call and construct
  dispatch when the program can read it through a value.
- Reserve the primitive wrappers for arguments whose kinds are unknown
  at that call. Reuse the direct Object construction algorithm.
- Keep ordinary user functions on their own path even when read from
  a property named constructor.

## Validation

Compare calls and construction with Node for fresh objects, primitives,
object identity, evaluation of extra arguments and a user constructor.
Exercise the ES5 constructor case and the ES5 and ES2015 with files.
