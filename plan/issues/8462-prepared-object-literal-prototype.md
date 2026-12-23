---
id: 8462
title: "`__proto__: value` in an object literal on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [3518, 8167]
assignee: "ttraenkler/session-e"
---

# The prototype of an object literal

`{ __proto__: value }` sets the new object's [[Prototype]] and defines no property (§13.2.5.5, §B.3.1 before ES2026).
The Prepared path refuses every literal that holds it: "ordinary descriptor key/prototype requires an explicit
evaluated plan".

## Implementation Plan

### Measurement

71 files under `test262/test` hold such a literal (syntax census, 2026-12-22): 35 in `built-ins/Iterator/prototype`,
15 in `staging`, 8 in `language/expressions/object`, the rest one to four each. 56 of them have a row in the standalone
run (`staging` has none). `TEST262_COMPILER_PATH=ir`, on the head of PR 8409 (`272fdc86af`): 4 pass, 51 are compile
errors, 50 of them this one, and 1 fails.

### Target structure

- `src/shared/property-key-fold.ts`: `setsLiteralPrototype`, the one test for the syntax. The computed, shorthand and
  method forms define a property and are not it.
- `src/ir/objects/element-key.ts`: `setLiteralPrototype`, next to the literal's keys: one helper call at the property's
  place in the evaluation order. `src/ir/from-ast.ts` asks it once per element and does not grow.
- `src/ir/program/dynamic-literal-prototype.ts` (new): the helper's algorithm over the value's kinds. An object or null
  links through the `js.object.set-prototype-link` that `Object.create` uses; any other value is ignored; a function or
  an exotic object is a named abort, as it is for `Object.create`.
- `src/ir/objects/source-plain-objects.ts`: the literal counts as an object made from a prototype, as `Object.create`
  does, so the realm answers reads through the link.
- The ordinary pipeline keeps its refusal.

### Acceptance criteria

- Order of evaluation, own keys, reads, writes, `in`, `for-in`, ToPrimitive and `instanceof` through the link agree
  with node, for object, null and primitive values.
- Quality: one syntax test, one link operation shared with `Object.create`, no change for a literal without the form.

## Result

The same 56 rows, 2026-12-22. "Before" is the run above; "After" is main `09aa806e79` with this change (the same verdicts
file by file as on PR 8409's head with it):

|                 | Before | After |
| --------------- | ------ | ----- |
| pass            | 4      | 8     |
| compile error   | 51     | 8     |
| fail            | 1      | 40    |

Four files of `language/expressions/object` turn green, none is lost. The next stops of the others:

| Files | Next stop                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------- |
| 35    | the realm's abort for a call of a built-in it does not have: the Iterator helpers (files of `built-ins/Iterator` without this literal stop there too) |
| 4     | `super` in an object literal's method                                                                            |
| 9     | `Error.prototype.stack` (2), an error's `stack` member, `SuppressedError` (#8459), a BigInt literal, an async generator completion, a function as the prototype (named abort), a redefined `Object.prototype.__proto__`, `Object.setPrototypeOf(Object.prototype, …)` |

Reading or writing the **member** `o.__proto__` is not part of this: it stays the named abort of `Object.prototype`'s
accessor.
