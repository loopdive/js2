---
id: 8192
title: "Admit nested class expressions with self-contained methods on the standalone Prepared path"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [7840, 7842, 8190]
assignee: "ttraenkler/codex"
---

# Class values in nested expressions

The joint ES2015 run on 7e8a91258 plus the script lexical change left 42
blocked destructuring files. In 32, parameter defaults create a class
expression with no outer captures. The placement check rejected these
before reaching the existing fresh constructor and method allocation.

## Implementation Plan

- Teach misplaced in prepared-class-refusals.ts to admit a class expression
  whose members need no outer environment. Keep declarations, heritage,
  computed keys and captures outside this proof.
- Use the existing emitClassValue path at the point of evaluation. Preserve
  all member and name checks, including explicit names and static name methods.

## Acceptance Criteria

- Compare per-call identity, prototype, method, binding names and skipped
  defaults with Node. Refuse captures and dynamic keys before lowering.
- Verify all 32 ES2015 files and rerun green class controls in standalone IR.

## Verification

On 7e8a91258bce, 40 of 125 previously refused files across five editions
now pass with verified standalone IR execution. All 40 are ES2015. The
other 85 still fail compilation. Ten ES2022 frontend negatives still pass.
Checking terminal ownership prevents an internal missing-signature error
for closure-owned members. Both class suites passed all 40 tests.
