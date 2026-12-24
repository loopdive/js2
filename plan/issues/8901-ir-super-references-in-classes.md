---
id: 8901
title: "IR: `super` references in classes beyond a derived constructor's own `super(…)` call"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes
es_edition: ES2015
goal: standalone-gap
related: [7840, 8167, 8309, 8336, 8385, 8895, 8947]
assignee: "ttraenkler/claude-lane-super"
origin: "Project lead, 2026-12-24: move what the direct code generator does and the IR path does not onto the IR path"
---

# #8901 — `super.x`, `super[x]` and `super()` from an arrow in classes

## Problem

```js
class B extends A {
  constructor() { const init = () => super(); init(); } // refused
  m() { return super.m() + super[this.key]++; }         // refused
  static s = () => super.name;                          // refused
}
```

The Prepared whole-program path refused a class with any of these by name. 47 test262 files pass on the ordinary
pipeline and stop at that refusal (CI's IR run of cbb0964c, list `super.gap.txt` of this lane).

## Implementation Plan

**What exists.** `literal-super.ts` (#8309) lowers `super.x`, `super.x = v` and `super.m()` of an object literal's method
through four hooks in `from-ast.ts`; it refuses updates, compound writes, `delete`, optional calls and spread. Private
names (#8385) and `with` names already share one set of lowerings for every form of a reference (`reference-forms.ts`).

**Target structure.**

- `src/ir/objects/super-syntax.ts` (new, syntax only): what a `super` property and a `super(…)` call are, the element
  whose [[HomeObject]] a use reads, and whether an element's code uses it.
- `src/ir/objects/super-references.ts` (replaces `literal-super.ts`): the Reference of a `super` property (§13.3.7.3), for
  a literal's and a class's home alike, as a `CallableReference`. `reference-forms.ts` makes every form of it, so the
  four hooks in `from-ast.ts` become one, next to that of private names. `delete` is the one form of its own.
- A class's home objects are two more slots of its record (`class-record.ts`), which its members' code already takes, and
  arrows already capture, for private names.
- `this` is read through `this-binding.ts`, first, so an uninitialized `this` throws before the key is evaluated.
- An arrow in a derived constructor captures the constructor's frame (`derived-constructors.ts`): the record of the
  `this` binding, and for `super(…)` the heritage, the new object, `new.target` and the instance initializer.
- `prepared-class-refusals.ts` loses the two `super` refusals and the one of a closure over a derived `this`.

**Source in the old code.** `src/codegen/expressions/new-super.ts` (the order of `super` property access, the
ReferenceErrors) and `src/codegen/object-literal-super-base.ts`. Only the order of steps is taken: the old code finds the
parent's member at compile time, which is wrong once a prototype changes; the IR asks the home object at run time.

**Acceptance.** The gap files that need nothing else pass; the guard list loses none; a program without `super` keeps its
bytes; no form has a second lowering; `tests/issue-8901-ir-super-references-in-classes.test.ts` agrees with Node.

## Result (2026-12-24, on main 93444e9a1)

Lists and IR runs of this lane (`measure-ir.sh`, standalone, interpreter for `eval`):

| List | Before | After |
|---|---|---|
| gap, 48 files | 0 pass | 41 pass; 44 pass with main e21fcb2a59, and with d85e64513b, merged |
| guard, 120 files | 120 pass (CI at cbb0964c) | 120 pass (27 timed out in the first run on the busy box; all of them passed when run again); every third one, 40, with main merged: 40 pass |

What is left of the gap needs other work:

| Files | Stopped by |
|---|---|
| 3 × `class/subclass/derived-class-return-override-*-arrow.js` | `extends class {}`: a heritage that makes a function has no unit (#8167) |
| `delete/super-property-null-base.js` | `Object.setPrototypeOf(C, null)` on a class: the realm keeps a function's [[Prototype]], a named abort |

`super` in object literals gained what the shared forms bring: updates, compound writes, `delete`, optional calls and
spread, which #8309 refused. A failed or accessor-crossing write through `super` was wrong there: a setter that wrote
`super.y` where its own object is the receiver called itself without end. The write is now the program's shared [[Set]]
with a Receiver (`dynamic-object-operations.ts`), as `Reflect.set`'s.

#8947 (f35946e3fb) built `super` properties in class members in parallel, on main with #8895. It refused updates, spread
and arrows over a derived constructor's `super`; taken from it are its test cases and the one map of home slots by
placement in `class-record.ts`. Its extra file, `new.target/value-via-super-property.js`, needed only #8895.

**Bytes.** Before main was merged, 140 proving programs (rows 0–44, 300–329, 600–629, 770–804 of `prepared-byte-identity.mts`): no difference.

**Not supported, refused by name:** a tagged template through `super`, a `for (super.x in o)` head (as any member there);
both are refused while lowering. A class member read into a number local (`s += super.x`) is refused as `s += this.x` is
on main: the number-slot proof does not look into class members.

**Fresh-context review of 3aa562c836:** no wrong answer and no program that main compiles and this refuses. Fixed: a dead
`super` hook in `lowerStatementMethodCall`, and the pair of `this` bindings two capture lists spelled out
(`THIS_BINDINGS`). Rebutted: `keepClassOfRecord` checks its own condition because it has two causes, while its caller
already holds the one of `keepPrototypeOfRecord`; `this.#m?.()` is a feature of its own.

**Checked after the review of #8947** (main d85e64513b merged), with a test for each:

- `super.toString()` and the other methods of `Object.prototype` in a class: the realm keeps them for every home.
- A store through `super` on a primitive `this` calls an inherited setter, in classes and literals, compound forms
  included; without a setter it fails as OrdinarySet does: a TypeError in strict code, nothing in sloppy code.
