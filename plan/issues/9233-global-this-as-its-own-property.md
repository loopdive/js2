---
id: 9233
title: "Prepared path: the global object holds itself as `globalThis`"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: conformance
area: ir
language_feature: globalThis
es_edition: ES2020
goal: ir-full-coverage
sprint: current
depends_on: [8897]
related: [8551, 9304]
---

# #9233 — the global object holds itself as `globalThis`

## Problem

`Object.getOwnPropertyDescriptor(this, "globalThis")` stops a program on the IR path. The realm's table of global names
has the row, but `HELD_GLOBALS`, the names a program may ask the global object for by a key, does not, so a program that
spells the name never holds the property.

## Implementation Plan

- `builtin-prototype-keys.ts`: one `GLOBAL_OBJECT_ROW` that both `GLOBAL_NAME_PROPERTIES` and `HELD_GLOBALS` list. It
  replaces the literal in the first.
- `source-plain-objects.ts` (`reserveGlobalNames`): the row has no realm family to reserve, because a program that has the
  global object holds it already.

Acceptance criteria: `test262/test/built-ins/global/property-descriptor.js` passes; no second list of names.

## Result

The file passes (IR path, standalone, 2026-12-25). 116 files of `built-ins/global`, `language/global-code` and
`Object.getOwnPropertyNames` lose nothing against the base branch.

Still stops: `globalThis.globalThis` written directly (#9304 stores such member reads), and a read of the global object by a
name that is not a literal (`this[k]`) or `delete this.globalThis`, as for every other built-in there (`Map`).

Tests: `tests/issue-9233-global-this-property.test.ts`, compared with Node.
