---
id: 7919
title: "Prepared IR path: an assignment to an undeclared name is a property of the global object (#7372 slice 3)"
status: done
completed: 2026-12-25
assignee: ttraenkler/claude-es5-ir
created: 2026-12-08
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
sprint: current
depends_on: [7372]
related: [7372, 7609, 7707, 7949]
# 2026-12-08: src/ir/program-source.ts +2, the startup plan's input (`createdProperties`) and the source-map
# capture's field list for it, beside the two lines #7949 added for `scriptVarProperty`. Both are wiring of an
# existing call and list; the names come from src/ir/script-var-properties.ts.
loc-budget-allow:
  - src/ir/program-source.ts
---

# #7919 — Assignments to undeclared names on the Prepared path

Slice 3 of [#7372](7372-prepared-script-scope-mechanisms.md), planned there and not started by its lane.

## Problem

A program that writes a name no declaration binds is refused on the Prepared path
(`assignment to undeclared identifier "y"`), and a read of such a name before the write
(`x + (x = 1)`) is refused as `identifier "x" is not in scope`: #7707's absence proof does not hold for a name the
program writes. ES5 test262 has a family of these (`S11.*_A2.4_T3/T4`, `S11.2.4_A1.4_*`, `11.13.1-4-1`, …), each in
the sloppy and the strict run.

## Implementation Plan

Semantics (§6.2.5.5 GetValue, §6.2.5.6 PutValue, §9.1.1.4 the global Environment Record):

- a sloppy write of an unresolvable name creates an own data property of the global object
  (writable, enumerable, configurable);
- a read, an update or a strict write while the property is absent throws ReferenceError (HasBinding of the global
  object is HasProperty);
- `typeof` of the absent name answers `"undefined"`.

Structure (each piece extends the mechanism #7949 built for observed Script `var`s; one module,
`src/ir/script-property-reference.ts`, takes #7949's `scriptProperty` out of from-ast.ts together with the new
presence test, so the god-file does not grow):

- `src/ir/script-var-properties.ts`: `implicitScriptGlobals` finds the names (an assignment target the checker binds
  to nothing; not a provided or realm global, not an `Object.prototype` key, not `globalThis` / `arguments`; none
  when the script spells `eval` or has a `with`). `scriptVarProperties` resolves them as Script properties and
  answers `mayBeAbsent` / `created`.
- `src/ir/from-ast.ts`: the existing `script-property` arms. One helper, `throwIfUnresolvable`, emits the
  HasProperty test (`emitPreparedHasProperty`, shared with `in`) and the existing `lowerUnresolvableRead` throw; the
  read, compound and update arms take the reference through `scriptPropertyReference`, a strict store calls the
  helper after its right-hand side (V8's order). `typeof` reads without the test.
- `src/ir/delete-lowering.ts`: `delete x` of such a name is the realm's [[Delete]] of the global object's property
  (configurable), not the `false` a declared Script `var` answers.
- Startup plan (`IrModuleInitPlan.createdProperties`), its two validators, the realm description
  (`createdProperties`) and the kernel's object row carry the names to the realm.
- Runtime: the global object stays identity-only. One helper, `createdKeyMiss`
  (`builtin-function-property-bodies.ts`), proves a created key missing: `findOwn` answers a miss instead of the
  unmodelled abort, and the lookup's parent link continues past the global object, for exactly those keys. Every
  other key still traps as before, and a realm without created keys emits nothing new.
- `src/ir/source-plain-objects.ts`: a bare read of a Script property reaches the global object, so the program
  admits the object kind (`'in'` on it no longer folds to a TypeError).

Acceptance:

- `tests/issue-7372-undeclared-globals.test.ts`: each program agrees with node in a fresh realm, and fails with its
  last check inverted; a script with `with` keeps its refusal.
- No ES5 pass → not-pass on the Prepared path against a base run of the same main.
- Quality: no duplicated presence test (one helper for reads, updates and strict writes); one runtime helper serves
  both places a created key's miss is proven.

## Result

See the PR description for the measured ES5 delta (local IR standalone runs of base and branch).

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `af2031856c` (2026-12-08).
