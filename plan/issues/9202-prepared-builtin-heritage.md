---
id: 9202
title: "Prepared path: classes that extend a built-in of a list, or Proxy"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8441, 8976, 9040, 9182]
assignee: "ttraenkler/claude-es2015-part2"
---

# #9202 — Built-ins of a list, and Proxy, as a class's heritage

## Problem

`class extends C {}` with `var C = errors[i]` aborted in `super(…)`: the program held no construction of a built-in under
that name. `class P extends Proxy {}` was refused at select, though it only has to throw. Two listed test262 files,
measured on main 1684a0b17 on 2026-12-24.

## Implementation Plan

- `new-target-survey.ts`: a callee that names a variable of a list's elements counts like a parameter (#9040): each
  built-in the program reads as a value may be it. Such constructors take the same arguments, so where one of them
  iterates its argument, the program also holds String iterators (`source-plain-objects.ts`).
- `prepared-class-refusals.ts`: `heritageRefusal` keeps out the Function family only. The definition's own check of
  `prototype` throws the TypeError for `Proxy`. The branches collapse to one test of an identifier.

Acceptance criteria: the two files pass; answers equal node's; a program without such classes compiles to the same bytes.

## Result

Measured 2026-12-25 on the branch, on top of #9182; "before" is #9161:

| Check | Before | Branch |
| --- | --- | --- |
| `Error/prototype/stack/getter-subclass.js`, `subclass/builtin-objects/Proxy/no-prototype-throws.js` | 0 pass | 2 pass |
| `scripts/prepared-byte-identity.mts`, 805 programs | | same bytes |
| 115 files of built-in subclasses and `Reflect.construct` | 101 pass | 104 pass |

The third file won is `Error/prototype/stack/getter-foreign-new-target.js`. No file lost.

A program that gives `Proxy` a prototype and then runs `super(…)` of a class that extends it aborts at run time.
