---
id: 8435
title: "Prepared IR path: `__proto__: value` in an object literal"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8309, 8371]
# 2026-12-22: one line, the call of the new lowering in the literal's member loop.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #8435 — `{ __proto__: value }` sets the prototype

## Problem

An object literal with a non-computed `__proto__: value` is refused by name ("ordinary descriptor key/prototype requires
an explicit evaluated plan"). 50 test262 files over all editions stop there first (2026-12-22, census on main
`a51e8bc45d`); 10 of them are ES2025 (iterator helpers over a plain iterator).

## Implementation Plan

§13.2.5.5 of the specification: a `PropertyName : AssignmentExpression` whose name is `__proto__` and not computed performs
[[SetPrototypeOf]] of the fresh object where the value is an object or null, and nothing otherwise.

1. `literalPrototype` (`src/ir/objects/element-key.ts`) is the one answer to whether a member is such a definition; the
   lowering and the source walk (`createsFromPrototype`, as for `Object.create`) both ask it.
2. The lowering calls one helper symbol, legalized next to the class heritage (`literalPrototypeLink`,
   `dynamic-class-heritage.ts`), which links with the realm's existing `js.object.set-prototype-link`.
3. A TypedArray as a prototype answers integer keys itself, which the realm does not model: the link aborts by name, as
   `Object.create` does. The class heritage uses the same link and gets the same guard: before, `new A()[0]` of a class
   whose parent's `prototype` is a TypedArray silently read `undefined`.

**Code quality.** No second key or prototype rule; from-ast grows by one line.

## Acceptance criteria

- Every form (string key, shorthand, method, accessor, computed key, non-object values, `null`, evaluation order, duplicates)
  agrees with node; no pass lost on at least 300 related files.

## Result

2026-12-22, census (`--harness real`):

| Files | Before | After |
|---|---|---|
| The 50 files, on main `a51e8bc45d` | 50 compile errors | 4 pass, 39 fail, 7 compile errors |
| The 50 files, over #8397 `01d23274e3` | 50 compile errors | 15 pass, 28 fail, 7 compile errors |
| 514 passing files over all editions | 425 pass, 89 negative tests skipped | the same, 0 lost |

Of the 35 left, 22 test the proposals `Iterator.prototype.includes`, `chunks` and `windows`, 4 need `super` in an object
literal (#8309), and 9 stop at single causes.

**Limits.** A TypedArray or a function as the prototype is a named abort at the link, not a wrong answer.
