---
id: 8459
title: "SuppressedError on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8353]
related: [8096, 8353]
assignee: "ttraenkler/session-e"
---

# SuppressedError

`SuppressedError(error, suppressed, message)` is an Error constructor whose instances carry two values of their own.
The realm does not have it, so a program that spells the name does not compile, even inside
`if (typeof SuppressedError !== 'undefined')`.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, 2026-12-22, on the head of PR 8409 (`272fdc86af`, #8353, main `999d893268`
merged in): the 35 files of `built-ins/Error/isError`, `built-ins/SuppressedError` and one `Error.prototype.stack` file.
5 pass. 25 of the 30 others stop at the name `SuppressedError`: 3 of ES2026 (`Error/isError`), 1 of `Error.prototype.stack`,
21 of `built-ins/SuppressedError`, which the edition table dates 2027 (`explicit-resource-management`).

### Target structure

SuppressedError follows AggregateError (#8096), the other Error constructor with operands before `message`:

- `src/runtime/contracts/realm-error-family.ts`: the name joins `NATIVE_ERROR_CONSTRUCTORS`, at the end, so no error
  selector moves. The family, its requirements and its prototype object follow from that list.
- `errorParameters`, in the same module, gives each constructor its length and abstract
  operations; the catalog row reads it instead of an `aggregate` flag tested twice. The selector stands next to
  AggregateError's, so the later ones move by one: at the end of the list every open branch appends and collides.
- `src/ir/program/dynamic-error-constructors.ts`: `defineOwn` replaces `defineErrors` (one hidden own property by name);
  `dynamicErrorConstruction` switches on the constructor for what comes before `message`.

### Acceptance criteria

- `message` (only if given), `error` and `suppressed`, in that order, each writable, non-enumerable, configurable;
  the last two present and `undefined` when not given; no `cause`, whatever a fourth argument says.
- Length 3; [[Prototype]] `%Error%`; its prototype object inherits from `Error.prototype`.
- AggregateError answers as before.
- Quality: one definition of a hidden own property, no second flag for a constructor's shape.

### Not covered

`class X extends SuppressedError` keeps the refusal of every realm Error heritage (#8167), and `$262.createRealm`
the one of a second realm.

## Result

Standalone, `TEST262_COMPILER_PATH=ir`, 2026-12-22. Base is the head of PR 8409, head the same tree with this change;
the 35 files of the measurement ran on both, 53 more (`using`, `await using`, the DisposableStacks) on the head only.

| Files                                 | Edition | Base pass | Head pass |
| ------------------------------------- | ------- | --------- | --------- |
| 12 of `Error/isError`                 | 2026    | 5         | 7         |
| 22 of `built-ins/SuppressedError`     | 2027    | 0         | 17        |
| 53 others that spell the name         | 2027    | not run   | 0         |

Still failing in the first two rows:

| Files                                                              | Next stop                                                       |
| ------------------------------------------------------------------ | --------------------------------------------------------------- |
| 2 of `isError` for another realm, `SuppressedError` proto-from-ctor-realm | `$262.createRealm`                                       |
| `isError` error-subclass                                           | a class that extends a realm Error (#8167)                      |
| `isError` bigints                                                  | a BigInt literal                                                |
| `isError` fake-errors                                              | `__proto__: value` in an object literal (#8462)                 |
| `SuppressedError` order-of-args-evaluation                         | a binding with a dynamic initializer and a number storage       |
| `SuppressedError` prop-desc                                        | the descriptor of a global object's built-in                    |
| `SuppressedError` newtarget-proto-custom                           | `Reflect.construct` whose newTarget is a proxy with a `get` trap throws, for any target |
| `SuppressedError` newtarget-proto-fallback                         | the `Function` constructor (#7487)                              |

The ordinary pipeline's output is unchanged: 180 binaries or errors (77 test programs that name `SuppressedError` or
`AggregateError` and the 13 playground examples, for the web and the standalone target) are equal on both trees.
