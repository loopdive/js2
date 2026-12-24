---
id: 8521
title: "Prepared path: a parameter's initializer that writes another parameter"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: standalone-mode
related: [7926, 8466, 8490]
---

# #8521 — a parameter's initializer that writes another parameter

## Problem

`(function (p, a = (p = 5)) { return p + a; })(1)` throws out of `compile()` on main `280badb5e3`: "assignment to non-slot
binding "p" — mutation pre-pass should have detected it". The whole program is lost, not only the function. PR 8513 turns the
throw into a refusal by name.

The cause: `collectMutatedLetNames` (`src/ir/functions/function-hoisting.ts`), which decides whether a parameter gets a slot,
walks the function's body only.

## Implementation Plan

- `collectMutatedLetNames` takes the function instead of its body. On the Prepared lane it walks the parameters, then the body.
  Nothing else changes: `lowerEntryParameterBindings` already seeds a parameter's slot before it binds the next one.
- `refuseParameterListWrite` (#8490) stays for what is left: a parameter a closure shares, whose cell the body's entry makes
  after the list is bound.
- Based on PR 8513, which contains PR 8502 (what a shared written parameter lives in).

**Code quality.** No new walk, predicate or flag: one existing walk gets one more root.
**Correctness.** Every program of the test agrees with node, or is refused by name.

## Result

Agrees with node: `=`, compound assignment, `++`, array and object patterns; in function expressions, declarations, arrows,
methods, constructors and generators; in a pattern's key or default; with a body `var` of the same name, with `arguments`.

Refused by name, as before: a parameter that a closure in the list or the body shares and that is written in the list; a body
`var` with an initializer that redeclares the parameter. `**=`, `??=`, `||=`, `&&=` and a list with a rest parameter
agree with node since main a1c72ef6b3 (#8468, #8383).

No test262 file changes: of 24,153 non-passing files (2026-12-21) none ends with this message. It is a correctness fix for
programs.
