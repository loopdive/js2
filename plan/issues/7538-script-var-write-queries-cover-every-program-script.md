---
id: 7538
title: "Script-var write and binding-site queries cover only the declaring file, not every script of the program"
status: backlog
created: 2026-11-26
updated: 2026-11-26
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: core-semantics
sprint: Backlog
related: [7455, 7457]
---

# #7538 — script-var queries must cover every script of the program

## Problem

Scripts share the global object (§9.1.1.4). A top-level `var o` or `function o() {}` in one script is the same
binding as in every other script of the program. Today the script-var queries read only the declaring file:

- `scriptVarWrites` / `preparedBindingRewritten` (`src/ir/module-binding-script-var.ts`);
- `scriptVarHoldsItsInitializer` / `nameIsBoundOnceAndNeverWritten` (#7455);
- the call planner's dynamic-scope refusal (#7507).

So a write in another script, or a `function o(){}` in another script (a binding site that overwrites `o` when
that script is instantiated), is missed. This is PR 4 of the #7455 plan, postponed by the lead on 2026-11-26.

## Why postponed

The Prepared path compiles one script, so this has zero Prepared yield. Only `compileMulti` / `compileProject`
programs with several scripts are affected.

## Implementation Plan (lead's choice)

- Thread the program's script files explicitly through the callers, from the select / driver level, as
  `scripts: readonly ts.SourceFile[]`.
- Not a registry keyed by checker: that would be hidden global state.
- `bindingWrites` already takes `files`.
- The binding-site count reads the spelling index of the same files the write query covers.

## Acceptance criteria

- Kill tests, each refused:
  - a write of `o` in another script;
  - a `function o(){}` in another script;
  - a `with` or `eval` in another script.
- Every admission or output that changes in multi-script programs of the equivalence corpus is listed and
  classified.
