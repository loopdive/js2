---
id: 8370
title: "Object.assign on the Prepared path"
status: in-review
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: object-statics
goal: ir-full-coverage
sprint: current
related: [8334, 8355, 7354]
depends_on: [8334]
assignee: "ttraenkler/claude-object-assign"
---

# Object.assign on the Prepared path

`Object.assign(target, ...sources)` (ES2015, §20.1.2.1) is not implemented on the Prepared whole-program path. The
catalog lists `%Object.assign%` but not as native (`NATIVE_OBJECT_STATICS`, `src/runtime/contracts/native-realm-catalog.ts`),
so the call goes through the function object and ends in the realm's built-in caller:
`call through a value of a built-in the realm cannot call`, a run-time trap.

## Implementation Plan

Measured before the change, 2026-12-21, origin/main a45100cc3f, IR path, standalone:

- Lock-free census (`scripts/ir-census/prepared-census.mts --harness real`) of the 38 files in
  `test/built-ins/Object/assign`: 5 pass, 33 fail.
- `all-nonpass.json` of the same day: the same 33, each with that trap. 40 test262 files mention `Object.assign`; the
  2 outside the directory are 1 passing file and 1 that fails earlier on `SuppressedError`.
- Open PRs: none names `Object.assign` (`gh pr list`, titles and branch names, 2026-12-21).

The operation is the walk CopyDataProperties already does in #8334 (own keys once, per key the descriptor, then
[[Get]] where it is enumerable), with a throwing [[Set]] on the target in place of CreateDataProperty. Like the
spread, it calls the program's getters and setters between realm operations, so it is written at the front end and
not as a realm body.

Where the change lives:

- `src/ir/objects/copy-data-properties.ts`: the walk becomes `copyOwnEnumerable(builder, source, excluded, store)`.
  `emitCopyDataProperties` passes the data-property define as its store; new `emitObjectAssign(builder, target,
  sources)` does ToObject of the target with the existing `PREPARED_WITH_OBJECT` helper (TypeError for `undefined` and
  `null`, a wrapper for a primitive) and passes the strict dynamic member write. No second loop.
- `src/ir/realm/realm-static-call.ts`: `tryLowerRealmStaticCall` also recognises `Object.assign` (same receiver check,
  through one `objectStaticCallName`), evaluates the arguments as it does for the native statics, and calls
  `emitObjectAssign`. A spread argument is refused at build time, as for the other statics.
- `src/ir/objects/source-plain-objects.ts`: a program with such a call holds objects and the Array family (the key
  list), by the same `isObjectAssignCall`.

Not in scope: `Object.assign` held as a value and called later (`var f = Object.assign`), which stays the realm's
trap; the catalog row stays non-native for that reason.

Acceptance:

- Correctness: the 38 files re-measured; a regression sample of files that pass on main keeps every pass.
- Code quality: one walk with two stores; no new legalization helper, no realm body, no host import; the receiver
  check exists once.
