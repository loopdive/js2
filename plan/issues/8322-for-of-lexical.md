---
id: 8322
title: "Distinguish the lexical for-of RHS environment from iteration bindings"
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
related: [7839, 8115, 8321]
assignee: "ttraenkler/codex"
---

# Lexical for-of environments

The iterable runs in a separate environment whose head bindings stay
uninitialized, including for a deferred read inside a closure. Each body
iteration gets fresh bindings. A shadowing pattern must leave the outer
binding intact.

## Implementation Plan

Use the declaration oracle and bindingDeclarationList in the IR bindings
module to recognize reads in the iterable. Emit the existing ReferenceError
at the read, preserving preceding effects. Keep ambiguous writes and
unproved default dependencies out of the new route. Reuse the ordinary
leaf binder in the iteration scope. Keep the AST driver within its budget.
Compare closures, typeof, side effects, self references and earlier leaves
with Node and replay ES2015 for-of plus ES5 for-in on standalone IR.

## Validation

Test262 b363f29d3c43, standalone WasmGC IR on the compiler sources of
1aec7901c6d8. The let and const head TDZ cases and four lexical scope
cases go from zero to six passes. The new tests cover wrong-answer
controls, deferred closures, writes and unsafe default dependencies.
The three historical array iterator aborts already failed on the base.
Check their iteration results against Node in separate realms.
