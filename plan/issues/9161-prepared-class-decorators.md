---
id: 9161
title: "Prepared path: decorators of classes and their elements"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: decorators
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7488, 8159, 8336]
assignee: "ttraenkler/claude-es2015-part2"
---

# #9161 — Decorators on the Prepared path

## Problem

A class with a decorator was refused at select (#7488). 20 test262 files that count as ES2015 use one
(`language/{expressions,statements}/class/decorator/syntax`), measured on main 1684a0b17 on 2026-12-24.

## Implementation Plan

The class value (`src/ir/classes/class-values.ts`) already evaluates a class's heritage and keys in order, so the
decorators are lowered there, not by a source rewrite.

- `src/ir/classes/class-decorators.ts` (new): evaluates the decorators, calls them with a value and a context, and puts
  what they answer in the place of the value. What a field's decorator answers is kept in the class's record, which the
  initializer unit already takes.
- `class-values.ts`: a class whose elements have decorators defines its elements after all of them were evaluated.
- `src/shared/class-syntax.ts`: `definitionParts` and `classDefinitionParts` say once which parts of an element or a class
  the surrounding code evaluates. They replace the copies in seven modules, each of which knew the computed name only.
- `prepared-class-refusals.ts`: `classDefinitionRefusal` goes; `decoratorRefusal` names what is left.

Not made, and refused by name: `addInitializer`, `access` and `metadata` of the context, a decorated auto-accessor, and
TypeScript's decorators of parameters; and, for a top-level class with static elements, its name in a function of a
decorator, whose read would still meet the TDZ.

Left open (#7842): a method or constructor that a decorator calls before the class is defined reads the class's name as
`undefined` or as the class, where the proposal throws a ReferenceError.

Acceptance criteria: the 20 files pass; answers equal node's on TypeScript's down-level output; a program without
decorators compiles to the same bytes; one predicate for the parts a definition evaluates.

## Result

Measured 2026-12-24 on the branch, base main 1684a0b17:

| Check | Base | Branch |
| --- | --- | --- |
| 20 decorator files of test262 (IR path, standalone) | 0 pass | 20 pass |
| `scripts/prepared-byte-identity.mts`, 805 programs without decorators | | same bytes |

`tests/issue-9161-decorators.test.ts` compares order, context, replacement, field initializers, `this` static blocks and
the refusals with node on TypeScript's down-level output. A static field of a class whose decorator answers another class
is defined on the answer, as its static blocks run on it; TypeScript leaves the field on the original.
