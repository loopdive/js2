---
id: 8947
title: "Prepared IR path: super property references in class members, through one shared [[HomeObject]] mechanism"
status: done
assignee: ttraenkler/claude-es2015-w17
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: super-property
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8167, 8356, 8385]
related: [7488]
---

# #8947 — `super.x`, `super[k]` and `super.m()` in class members on the Prepared path

## Problem (measured)

Select refuses every class whose member holds a `super` property reference: "class C has a `super` reference other
than a derived constructor's own `super(…)` call (#8167)". Census of the 222 test262 files that hold `super.` or
`super[` and are ES2015 files, or class files of any edition (`prepared-census.mts --harness real`, main ef4490b73e,
2026-12-24): 57 pass, 40 refused by that message (26 in the ES2015 edition: `language/expressions/super/prop-*-cls-*`,
`new.target/value-via-super-property.js`, `delete/super-property*.js`, `arrow-function/lexical-super-property*.js`,
`module-code/namespace/internals/super-*`, `statements/class/definition/{numeric-property-names,this-access-restriction}.js`,
`statements/class/syntax/class-body-method-definition-super-property.js`; 14 later-edition files under
`statements/class/super/` and `statements/class/elements/super-access-inside-a-private-*`).

## Spec

- §15.7.14 / §10.2.7 MakeMethod: an instance member's and the constructor's [[HomeObject]] is the class's prototype, a
  static member's the class itself.
- §13.3.7.1 `super.x` / `super[e]`: GetThisBinding first (a ReferenceError before `super(…)` in a derived
  constructor), then `e` and GetValue, then MakeSuperPropertyReference: GetSuperBase reads
  [[HomeObject]].[[GetPrototypeOf]]() at the access, so `Object.setPrototypeOf(home, …)` changes the result.
- GetValue / PutValue: ToObject of a `null` base is a TypeError, then ToPropertyKey, then [[Get]] / [[Set]] with
  `this` as the receiver; a strict [[Set]] that answers false is a TypeError.
- §13.5.1.2 `delete super.x`: the reference is evaluated (key expression, `this`, the base), then a ReferenceError.

## Implementation Plan

**Module.** `src/ir/objects/literal-super.ts` becomes the one home-object mechanism (renamed exports, file kept, so no
hot-file importer has to change): the object-literal home stays the captured `HOME_OBJECT` binding; a class member's
home is read from its class's record (`class-record.ts`, #8356), which a member already receives as a leading parameter
(`leadingClassRecord`) and an arrow already captures by name (`collectFreeBindings`, as for private names).

- `class-record.ts`: `holdsClassRecord` / `takesClassRecord` also hold for a class / member with a super property
  reference of its own (`usesHomeObject`, a new pure-syntax module `src/shared/home-object-references.ts` with
  `homeOwner` / `homeClass`, so `class-record.ts` and `literal-super.ts` import no cycle); `keepClassOfRecord` becomes `keepHomesOfRecord`, keeping the class
  (the existing `class` slot, also the static private-element key) and its prototype in the record where a member
  reads them; `classHomeObject(b, record, placement)` reads one.
- `class-values.ts` `defineClass`: computes the prototype home also where only the record needs it, and passes both
  homes to `keepHomesOfRecord`.
- `literal-super.ts`: `superReference` (was `literalSuper`) resolves the home (`HOME_OBJECT` binding or the class
  record's slot), reads the receiver through `this-binding.ts`'s shared `boundThis` (split out of `lowerThis`, so a
  derived constructor's read is its frame record's TDZ check), and gains the `delete` operation. `usesHomeObject`
  (was `usesLiteralHome`) also answers a class member, so its entry binds `this` (`boundCodeStrictness`).
  `unsupportedSuperUse` is the form check `unsupportedLiteralSuper` had inline; both object methods and class members
  ask it.
- `closure-captures.ts` `inheritedNames`: an arrow whose super belongs to a class member inherits the record and `this`
  (`homeBindings`, next to the object-literal case it replaces).
- `prepared-class-refusals.ts` `derivedConstructorRefusal`: admits a super property reference whose home member is the
  member itself (arrows included, except in a derived constructor, whose `this` is no capture: refused as before) in a
  form `unsupportedSuperUse` accepts. A super reference in a computed key or a nested function stays refused.
- `from-ast.ts`: the renamed calls only; `superReference` takes `delete <super reference>` itself, from the expression
  lowering's existing first step.

**Reuse / removed duplicate.** No second super lowering: the class path reuses `emitLiteralSuper`'s get/set/call/delete
steps, the class record and its capture rule. `lowerThis`'s binding read is shared instead of `literalSuper`'s own
`scope.get("this")`.

**Out of scope (still refused by name).** Super in a field initializer or static block, in a computed key, in an
arrow of a derived constructor, compound assignment / update / destructuring targets, optional and spread calls,
tagged templates.

**Acceptance.**

- The 40 refused files compile; no file of the 222 goes pass → not-pass; 0 pass → not-pass on the 1,200-file ES5
  sample (`/home/user/lanes/s5.txt`).
- Programs without a super property reference compile byte-identically (10 programs).
- `tests/issue-8947-class-super-properties.test.ts`: Node agreement for get, set, call, computed key order,
  `setPrototypeOf` on the home, static home, accessors, arrows, derived-constructor TDZ, delete.
- Code quality: one home-object module for object literals and classes; no new lowering of the reference steps; each
  changed unit keeps its size budget.

## Result

Implemented as planned; tests in `tests/issue-8947-class-super-properties.test.ts` (Node agreement: get / set / call in
methods, accessors, static members and constructors; the base looked up at the access after `setPrototypeOf`; a
borrowed method; key and RHS order; null base; derived-constructor TDZ incl. `super[super()]`; arrows, nested
arrows and nested classes; `delete`; object-literal super beside classes; three named refusals).

Also: `throwWhen` (a copy of `emitThrowTypeErrorIf` with the realm maker) is folded into the shared helper;
`lowerThis` and the super lowering share `boundThis`; `delete super.x` in object methods now lowers too (it was
refused). `derivedConstructorRefusal` is renamed `superAndThisRefusal`. Tests whose refusal case was a now-supported
super property (`issue-7844`, `issue-8167`, `issue-8309`) use a still-refused form instead.

Measured on head ef4490b73e + this change, 2026-12-24 (`prepared-census.mts --harness real --jobs 2`):

| Set | Base pass | Branch pass | Won | Lost |
| --- | --- | --- | --- | --- |
| 222 super-property files (ES2015 + class files of any edition) | 57 | 92 | 35 | 0 |
| of which ES2015 edition (82) | 33 | 55 | 22 | 0 |
| ES5 sample, the 345 of `s5.txt` with `class` / `super` / `this` / `prototype`; base `w15/s5-base.jsonl` (main 6609241946) | 312 | 325 | 13 (main since that base) | 0 |

Of the 40 refused files, 35 pass. Left: `lexical-super-property-from-within-constructor.js` (an arrow over a derived
constructor's super, refused by name: the frame record is no capture), `delete/super-property-null-base.js`
(`Object.setPrototypeOf` of a function, a named run-time abort), `class-body-method-definition-super-property.js`
(`super.toString()` calls Object.prototype.toString as a value, a named realm abort), and the two
`module-code/namespace/internals/super-*` files (module namespace [[Set]] through a super reference).

Byte identity: 10 programs without a super property in a class compile to identical bytes (including two object-literal
super programs). Compile time of four class programs: within noise (base 1.9–3.9 s, branch 1.8–3.7 s per compile).
