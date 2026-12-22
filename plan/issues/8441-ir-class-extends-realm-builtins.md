---
id: 8441
title: "Prepared IR path: a class that extends a realm built-in — super(…) makes its object, and its species"
status: done
assignee: ttraenkler/claude-ir-class-extends-builtins
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8167]
related: [8083, 8098, 8108, 8397]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-22 (#8441): +2 lines, the predicate `isPartialConstructor` beside `provesConstructorOwnMiss`, over the same
  # private table of partial constructor rows.
---

# #8441 — `extends` a realm built-in

## Problem (measured)

Subset: the 145 ES2015 edition files whose source holds `extends <realm constructor>` (`subclass-builtins`,
`subclass/builtin-objects`, and the built-ins' own subclassing files). `prepared-census.mts --harness real` on main
999d893268, 2026-12-22: **7 pass**, 8 fail, 114 compile errors, 16 negative (skipped). Nearly all of the compile errors
are one refusal, #8167's "extends the realm global `X`, whose instances the Prepared path does not make".

## Implementation Plan

1. **`super(…)` of a built-in parent**: `src/ir/program/dynamic-builtin-super.ts`, beside `dynamic-class-heritage.ts`,
   which owns SuperCall and keeps the choice between a source parent and a built-in. The parent is recognised by its
   identity. Construct(parent, arguments, new.target) is the construction the parent's family writes for its own `new`
   (`dynamicRealmConstruction`), then its [[Prototype]] is linked to new.target's `prototype`, which is the
   [[Prototype]] of the ordinary object the derived [[Construct]] already made. A keyed collection reads its adder off
   the new object, so it is linked before it adds (`dynamicCollectionConstruction`'s `link`).
   - `Object` is always tested, as before: its object is the new object itself.
   - The arguments come from the vector of `super(…)`. A missing one reads `undefined`; only String, Number, Boolean,
     Date and Array tell the two apart, and ask the count.
2. **Which built-ins**: `ProgramObjects.builtinHeritages`, the realm constructors the source names in an `extends`
   clause. Other programs compile to the same bytes. A parent that arrives only through a variable stays the named
   run-time abort.
3. **Select**: `heritageRefusal` refuses a realm global that is no `HeritageConstructor`: `Function` (dynamic code) and
   `Proxy` (no `prototype`).
4. **Species**: with a subclass, `constructor` of an array is no longer always `%Array%`. `arraySpeciesCreate`
   (map, filter, slice, concat) reads the @@species and constructs it, where it ended at a run-time abort (program with
   Symbols) or made a plain Array (without). `typedArraySpeciesCreate` does so without Symbols too. Both do it where the
   program holds Symbols or a derived class (`readsSpecies`). They and the promise and buffer `speciesConstructor` read
   it through one helper (`readSpecies`). A species that is a built-in other than %Array% is a named run-time abort
   (`unlessBuiltinSpecies`, moved from the TypedArray module and shared): the realm's [[Call]] of it is no [[Construct]].
5. **`instanceof` in a program with Symbols**: it reads @@hasInstance off the constructor. The realm's partial
   constructor rows did not prove that they lack it, so even `[] instanceof Array` trapped. The proof %TypedArray% had
   now covers each partial constructor row, and likewise that a constructor without its own @@species inherits none.
6. **`new ArrayBuffer(length, options)`** ignores options that are no object, as §25.1.3.7 does, so that `super(…)` can
   pass its second argument on; an options object stays the abort of a resizable buffer.
7. **`String.prototype.replace` and `split`** run the realm's matcher only for a RegExp whose [[Prototype]] is
   %RegExp.prototype% (`unlessSubclassMade`): one a class made may inherit another `exec` or `flags`, so it is a named
   abort there. `test`, `match` and `search` already look `exec` up.

**Reuse and removed duplicates.** No construction is written a second time. CreateArrayFromList moves out of the Proxy
module to `arrayOfArguments`; the abort for a constructed Proxy is shared by Array.from and the species
(`unlessProxyMade`); three spellings of the @@species read become `readSpecies`.

**Code quality acceptance.** One new module with one concern; no edit to `from-ast.ts`; no new IR instruction kind and no
new realm contract; no family is named twice.

**Correctness acceptance.** No pass lost in the subset, in related ES2015 files and in an ES5 guard;
`scripts/prepared-byte-identity.mts` unchanged for programs without a derived class, Symbols, promises, buffers with
options or the species of a TypedArray; node agreement and
the refusals pinned in `tests/issue-8441-ir-class-extends-builtins.test.ts`.

## Not in scope

- `extends Function` and `extends GeneratorFunction` (dynamic code), `new.target`, `super` properties, a spread in
  `super(…)` (#8167's refusals).
- `Reflect.construct(Sub, args, other)` (possible since PR 8392) where `other.prototype` is no object: the prototype due
  is the built-in's own, not Object.prototype. The new object does not tell the two apart, so a built-in parent with
  Object.prototype as the new prototype is a named abort (`unlessDefaultPrototype`).
- `new RegExp(value)` in a program that names `Symbol` stays refused, so a RegExp subclass there is too.

## Result

Measured 2026-12-22, `scripts/ir-census/prepared-census.mts --harness real`, base main 999d893268 for the ES2015 rows and
cf1d8e8887 for the others, head this branch with main cf1d8e8887 merged:

| Files                                             | Main       | This change | Lost |
| ------------------------------------------------- | ---------- | ----------- | ---- |
| the 145 files with `extends <realm constructor>`  | 7 pass     | 99 pass     | 0    |
| 319 related ES2015 files                          | 224 pass   | 260 pass    | 0    |
| ES5 guard, 1,199 of 1,200 random ES5 edition files | 1,068 pass | 1,068 pass  | 0    |

`scripts/prepared-byte-identity.mts`: all 805 programs identical to main cf1d8e8887.

Left in the 145 files: 17 compile errors and 13 failures, among them `extends Function` / `GeneratorFunction`, run-time
script evaluation, `delete super.x` and `super.x` before `super()`, and Promise combinators over a custom constructor.
