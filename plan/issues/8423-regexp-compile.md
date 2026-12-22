---
id: 8423
title: "RegExp.prototype.compile"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: RegExp.prototype.compile
goal: ir-full-coverage
depends_on: [8411]
related: [7699, 7807, 8410]
assignee: "ttraenkler/claude-lead"
loc-budget-allow:
  # (2026-12-22) One row of the table of realm callables; its body is in native-realm-regexp.ts.
  - src/backend/wasmgc/resources/native-source-objects.ts
  # (2026-12-22) One selector row, and the rows this branch carries from #8234 to #8411.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8423 -- RegExp.prototype.compile

## Problem

On the Prepared path (standalone) the realm knows the key `compile` of `RegExp.prototype` and holds nothing under it, so
every read of it is an abort.

## Measurements

Census of 2026-12-21/22 on main 16b7a835 plus #8403: 22 of the 23 files of `annexB/built-ins/RegExp/prototype/compile`
stop at that read (the other one at `class extends RegExp`).

## Implementation Plan

Stacked on #8411, whose branch holds the split of the RegExp construction this builds on.

1. **Algorithm** (new `src/ir/program/regexp-compile.ts`): Annex B.2.4.1. The initialized RegExp is made as a new one by
   the constructor's steps; the receiver then takes its matcher, and `lastIndex` is written last. So nothing changes
   where a conversion or the pattern throws, and a read-only `lastIndex` throws after the change, as specified.
2. **Reuse** (`dynamic-regexp-construction.ts`): `initializeRegExp` (from strings) and `copyRegExp` (from slots) leave
   `regExpOf`, where they were closures.
3. **Realm** (`native-realm-regexp.ts`): one callable, `js.object.regexp-adopt-matcher`. The matcher field of the RegExp
   type is mutable only in a program that uses it.
4. **Values:** RegExp.prototype's methods join `FAMILY_PROTOTYPE_METHODS`, so `RegExp.prototype.compile.call(…)` is
   answered. `exec` and `test` were missing there too.

### Acceptance criteria

- The compile files pass where the missing method was the only obstacle; no file that passed stops passing.
- Programs that do not name `compile` keep their size.
- Code quality: no second RegExpInitialize; one table row for the method and one for its value.

## Result

RESULT
