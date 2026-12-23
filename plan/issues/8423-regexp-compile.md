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

Census on the Prepared path, real harness, 2026-12-22, 286 files: `annexB/built-ins/RegExp`, `staging/sm/RegExp`, and
RegExp.prototype's `exec`, `test` and `toString`. Base: fb4335be03 (#8411 with main 8b0dc5bab9).

| Set | Base | This change |
| --- | --- | --- |
| `RegExp/prototype/compile` (23 files) | 0 | 14 |
| all 286 files | 175 | 199 |
| passed before, fails now | | 0 |

- Of the nine compile files left, six end in `regexp.toString()`, which this path does not have yet (#8424); the others
  need duplicate named groups, a second realm and `class extends RegExp`.
- One file each for `exec` and `test` read as a value passes as well.
- Ordinary programs: ten small ones, four with a RegExp, have the bytes the branch below gives them; nine of the ten
  those of main 3b72c19bb3 (the tenth, a string replace, is 12 bytes smaller through #8395). `compile` stays the last key
  of the row, or the string literals behind it would move.
- Aborts by name: a pattern outside the run-time compiler, and the `d` flag where the program reads a match result.

### Review of #8431 (2026-12-22): a finding that arose here

`"a,b;c;d".split(r, limit)` split by the new pattern where the limit's `valueOf` calls `r.compile(";")`; the
specification copies the RegExp first. A second case of the kind: `"aaa".replace(r, "b")`, whose `lastIndex` conversion
makes `r` global, replaced every match. Both, and @@split called directly, now abort by name: a program that spells
`compile` does not convert an object between the protocol check of a RegExp and the read of its matcher
(`unlessRecompiling`). #8431's @@split runs these programs. Every other conversion comes before the check or before the
matcher is read, as in the specification: the subject, a replacement, the `lastIndex` of `exec`, `test`, `match`,
`search` and `matchAll` (compared with node). A program without the name `compile` keeps its bytes. One that has it and
converts a harmless object there stops as well, also where `compile` is only a method of its own objects (a template
engine's): `"a,b".split(/,/, new Number(1))` beside `{ compile() {} }`, and a `replace` whose RegExp has an object as
`lastIndex`. Main answers both.

### Second review of #8431 (2026-12-22): two more conversions

- `new RegExp(r, flags)`, whose `flags.toString` calls `r.compile("z")`, took the new pattern; §22.2.4.1 reads
  [[OriginalSource]] first. `copyRegExp` now converts the flags past a copy of the slots, in a program that spells
  `compile`; the answer is node's. `compile(r2)` converts nothing, and the species constructions of `matchAll` and
  @@split convert the flags before they construct, as the specification does.
- `"xAx".split(r, limit)` checked the RegExp's protocol only after the limit's conversion, so a `valueOf` that deletes
  an own `flags` hid it (already so before this issue). The protocol is now checked before the conversion too, where the
  limit may hold an object. Such a program grows by that check.
