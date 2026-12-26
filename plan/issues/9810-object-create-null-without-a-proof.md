---
id: 9810
title: "Object.create(null) needs no proof over the whole program"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [3518, 8372, 8463, 9554, 9801]
---

# #9810 — Object.create(null) without a proof of its own

## Problem

`prepare-object-create.ts` (#3518) asks TypeScript in every program what `Object` and its `create` are declared as. Where
it can prove that nothing changes them, a call `Object.create(null)` gets a lowering of its own. Since then the realm's
calls handle this call for any program. In a compile the proof never succeeds any more: a review ran it through every
public entry point, for JavaScript and TypeScript files, and it did not answer once. In JavaScript files the type of
`Object` no longer comes from TypeScript (#9554).

Bringing the proof back for JavaScript files shows that its lowering is also incomplete: `typeof` of the object is refused,
as the result has the type of a foreign value instead of the dynamic one. With the right type, it emits the same bytes as
the call without the proof.

## Implementation Plan

- Remove `src/frontend/builtins/prepare-object-create.ts`, `preparedObjectCreateCall` and its lowering in `from-ast.ts`.
- `prepareSourceBuiltinResolvers` asks `nativeDynamicLane` itself, which was the other use of the proof's result.
- Tests of the proof go. New ones run what it guarded against: a parameter with the name `Object`, a replaced member and
  constructor, an alias, other forms of the call.

## Acceptance

- No change in emitted bytes for the proving programs; the new tests agree with Node.

## Result

Measured on 2026-12-26 against main 1b66e99256: 53 programs with the call (dictionaries with and without types, classes,
generators, several modules, a replaced or shadowed `Object`), on both backends, 232 compiles: the same bytes and answers. A
loop of 300,000 dictionaries takes the same time (17 ms on WasmGC, 20 ms on linear memory). All 805 proving programs, none
of which has the call, keep their bytes.
