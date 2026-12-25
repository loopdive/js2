---
id: 9182
title: "Prepared path: a class's name inside its definition, and one the program writes"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7842, 8329, 8477, 8925, 9161]
assignee: "ttraenkler/claude-es2015-part2"
---

# #9182 — The binding of a class's name on the Prepared path

## Problem

Two uses of a class's name were refused at select (#7842): a read that the definition of a nested class evaluates
(`class x extends x {}`), and any write (`class C {} C = 1`). Four listed test262 files need them, measured on main
1684a0b17 on 2026-12-24.

## Implementation Plan

- `entry-lexical-cells.ts` already has cells with a flag that says whether the binding is initialized. Its two steps
  become `bindUninitialized` and `initializeCell`, and `defineNamedClass` (`class-values.ts`) uses them instead of a cell
  of its own. The flag is made only where `namesItselfEarly` (`class-binding-reads.ts`) finds a read that may come
  first, so any other class compiles as before.
- A declaration the program writes gets a mutable home that may hold any value (`declarationValues`), as a rewritten
  function's does.
- `source-member-owners.ts`: a written class declaration's name is no proof of what it holds.
- `prepared-class-refusals.ts`: `bindingReads` and `unitsOnly` become the one predicate `isClassValue`; its list of reads
  had no user left.

Still refused by name (#7842): a class declaration that reads its own name and is written, since both names share one
home, and a class whose own decorator names it, which reads the binding around the class instead.

Acceptance criteria: the four files pass; answers equal node's; a program without such names compiles to the same bytes.

## Result

Measured 2026-12-25 on the branch, on top of #9161:

| Check | Before | Branch |
| --- | --- | --- |
| `class/name-binding/in-extends-expression*` (3 files), `global-code/decl-lex.js` | 0 pass | 4 pass |
| 101 test262 files of class names, subclasses, decorators and script lexicals | | 92 pass |
| `scripts/prepared-byte-identity.mts`, 805 programs | | same bytes |

Of the 9 others, 6 use `$262` script functions or an `eval` the path does not run, and 3 (`scope-name-lex-*`) read a
written name inside the class, still refused by name.
