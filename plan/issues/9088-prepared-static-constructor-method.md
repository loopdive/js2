---
id: 9088
title: "IR Prepared: `static constructor() {}` and `static async constructor() {}` are static methods"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: class, async-functions
goal: ir-full-coverage
sprint: current
related: [7840, 7961, 8336, 8364, 8812, 5195, 9130, 9131]
---

# #9088 — `static constructor() {}` is a static method on the Prepared path

## Problem (measured)

§15.7: a class element `static constructor() {}` (also `static async constructor() {}`) is an ordinary static method
whose key is "constructor", not the class's [[Construct]] code. TypeScript parses it as a `ConstructorDeclaration`
with a `static` modifier and no name node. On the Prepared path:

1. select refused the whole class: "class C has a static method named `constructor`, which the Prepared path does not
   define yet" (`prepared-class-refusals.ts`);
2. `C.constructor` on a class whose static accessor is named `constructor` aborted at run time: "member read
   'constructor' of a function needs Function.prototype's properties" — the read refuses the function kind outright
   where the realm's Function.prototype lacks the key, even when the function owns it.

Census (`prepared-census.mts --harness real --jobs 2`) of the 14 test262 files with a static element named
`constructor`, main `49481f2a5a` (2026-12-24): 4 pass, 4 compile errors (cause 1), 2 fail (cause 2), 4 negative.

| File (statements and expressions each) | Edition | main |
|---|---|---|
| `class/elements/syntax/valid/grammar-static-ctor-async-meth-valid.js` | ES2017 | CE |
| `class/elements/syntax/valid/grammar-static-ctor-meth-valid.js` | ES2015 | CE |
| `class/elements/syntax/valid/grammar-static-ctor-accessor-meth-valid.js` | ES2015 | fail |

## Implementation Plan

Modules and reuse:

- `src/shared/class-syntax.ts`: one predicate, `isClassConstructor` (a constructor declaration that is not static),
  beside `isStaticCtorMethod`, which becomes a type guard. `isDerivedConstructor` builds on it, so a static
  `constructor` of a derived class gets no derived frame.
- `src/shared/new-target-reads.ts`, `src/ir/functions/this-binding.ts`: the four ad hoc `ts.isConstructorDeclaration`
  tests that mean "the class's constructor" use `isClassConstructor`, so the static method's `new.target` is
  `undefined` as any method's.
- `src/ir/classes/class-values.ts`: `isClassElement` (members defined on a home) takes every member but the class's
  constructor; `elementKey` gives the static one the key "constructor". The separate `ClassElementDeclaration` type
  folds into `ClassMemberDeclaration`.
- `src/ir/functions/function-object-lowering.ts`, `function-declaration-values.ts`: the function-object source types
  admit the constructor declaration; `ownFunctionName` names it "constructor".
- `src/ir/async/generator-selection.ts`: `isClassFrameMethod` admits the static async one, so it answers a promise
  through the existing class async-method path (#8364).
- `src/ir/classes/prepared-class-refusals.ts`: the refusal goes.
- `src/ir/program/dynamic-member-access.ts`: the existing `ownFirst("function")` arm (#8812, so far for a named realm
  constructor) applies to every function receiver whose key the realm's Function.prototype lacks: an own property is
  read, anything else still aborts by name.
- Review follow-up: `findConstructorImplementation`, the class inventory (`src/ir/identity.ts`),
  `hasClassArgumentsFrame` (`src/ir/analysis/ast-scope.ts`) and `hasTailCall` (`src/ir/functions/function-returns.ts`)
  also use `isClassConstructor`. The static method takes the method arm of `hasClassArgumentsFrame`, so a
  `static async constructor` that uses `arguments` is refused at select, as any class async method is.
- Not in scope: a static accessor `constructor` inherited through a class heritage still aborts on read
  ([#9131](9131-prepared-inherited-function-own-accessor-read.md)).

No new module, IR instruction kind or realm row.

Acceptance:

- the 6 files above pass; 0 pass → not-pass on the ES5 and ES2015 1,200-file samples;
- Node agreement: `tests/issue-9088-static-constructor-method.test.ts` (plain, beside a constructor, implicit
  constructor, derived class with `super`, `new.target`, nested class, static accessor, async);
- code quality: no new predicate duplicates an existing one; the class-constructor test is one shared predicate.

## Result

Census on the branch (same options, same 14 files): 10 pass (+6), 0 lost.

| Sample | Base | Branch | pass → not-pass |
|---|---|---|---|
| 14 static-`constructor` files | 4 | 10 | 0 |
| ES5 sample `s5.txt` (1,200) | 1,059 (`w15/s5-base.jsonl`); the 69 not passing on the branch re-run on main `49481f2a5a`: 0 pass | 1,106 | 0 |
| ES2015 sample `s15.txt` (1,200) | 904 (`w15/s15-base.jsonl`); the 96 not passing on the branch re-run on main `49481f2a5a`: 0 pass | 1,069 | 0 |
| ES2017 files not passing at `2d6da74dda` (83 of 707) | 11 on main `49481f2a5a` | 13 | 0 |

Size: each test262 program that reads `.constructor` of a value that may be a function (the harness's
`assert.throws`) grows by 62 bytes (about 0.05 %; 10 sampled ES5 programs, all +62), the own-property test in front of
the abort. Four programs without the harness (functions, a class, `F.constructor` of a known function) are
byte-identical. Run time of passing programs is unchanged: the arm was an
abort before.

`tests/issue-7961-prepared-class-elements.test.ts` loses its row that pinned the old refusal. Its row "refuses a
generator returning its arguments object at select" was already red on main `49481f2a5a` and `009190de2f`: the
program is refused when the body is lowered ("arguments object beyond arguments.length"), not at select. The row now
states that, apart from the select table, so the file is green; the select-stage refusal is
[#9130](9130-prepared-arguments-refused-at-select-again.md).
