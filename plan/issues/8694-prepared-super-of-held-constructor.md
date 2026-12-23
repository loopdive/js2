---
id: 8694
title: "Prepared IR path: `super(…)` cannot make a built-in whose constructor arrives as a value"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: class-extends
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8470]
related: [8142, 8441, 8663, 8693]
---

# #8694 — `super(…)` over a constructor that arrives as a value

## Problem

```js
[Uint8Array, Float64Array].forEach(function (C) {
  class T extends C {}
  new T(2); // stops at run time
});
```

`super(…)` makes a built-in only where the program names it in an `extends` clause (#8441: `builtinHeritages`,
`src/ir/objects/source-plain-objects.ts`). Here the clause names a parameter, so no construction is compiled in.

**Yield, by a run** (2026-12-23, on 5a3b64337e, which is PR 8484 with main 4d55a254a3 and PRs 8421 and 8575; standalone,
`TEST262_COMPILER_PATH=ir`): 3 test262 files stop at this, all because the harness hands the constructor in as a parameter.

| File                                                                                                                    | Stops at                                          |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `language/statements/class/subclass/builtin-objects/TypedArray/regular-subclassing.js`                                  | this                                              |
| `language/statements/class/subclass/builtin-objects/TypedArray/super-must-be-called.js`                                 | this                                              |
| `built-ins/ArrayBuffer/isView/arg-is-typedarray-subclass-instance.js`                                                   | this                                              |
| `built-ins/TypedArray/prototype/map/speciesctor-resizable-buffer-grow.js`, `…-shrink.js`, `slice/speciesctor-resize.js` | earlier: a closure that captures a script binding |

The three compile for 32 to 34 s each on a loaded machine (load average about 12), and with the usual limit of 30 s they
timed out there. What this issue adds to the module makes that longer, so compile time belongs to the measurement.

## Implementation Plan

The program already knows which constructors it holds as values: `heldConstructors` and the TypedArrays beside it
(`src/ir/program/dynamic-held-constructors.ts`). `super(…)` asks that list.

| Module                                        | Change                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `src/ir/objects/source-plain-objects.ts`      | One fact: a class has a heritage that is neither a realm constructor's name nor a class or function declaration    |
| `src/ir/program/dynamic-held-constructors.ts` | The list of held constructors, TypedArrays included, is written once and exported; `heldConstructorRungs` reads it |
| `src/ir/program/dynamic-builtin-super.ts`     | `builtinSuperTests` adds the held constructors where that fact holds                                               |

- **Built after #8663**, which makes the list longer (`Array`, `RegExp`, `Date`, …) for calls and `new`. This issue makes
  `super(…)` read it. If #8663 exports the one list, the second row of the table is done.
- **Size first.** Twelve TypedArray constructions are added to `__ir_super_construct`. Measure the module before and after
  on the program above. If the growth is large, share one construction for the family, by element kind, as `new` over a
  value does.
- `unlessSubclassMade` (`dynamic-regexp-test.ts`) reads `builtinHeritages` too. Once #8663 puts RegExp on the list, it must
  ask the same question as `super(…)`: one function answers "which built-ins can `super(…)` make".

- A heritage that is a proxy is #8693's; PR 8584 later merges the question it asks of the proxy's innermost target into its
  helper. This issue does not touch it.

### Acceptance criteria

- `class T extends C` with `C` each of the TypedArray constructors, `Object` and the wrappers, through a parameter, an array
  element and a variable: the instance, its elements, `instanceof` and its prototype as in Node.
- A constructor that is not on the list stays the named stop.
- A program with no such heritage compiles to the same bytes.
- Quality: one list of held constructors; no copy of the test ladder.
