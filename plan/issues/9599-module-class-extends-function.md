---
id: 9599
title: "IR path: a module may define a class that extends Function"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
language_feature: classes
goal: npm-library-support
related: [8167, 8441, 9317]
---

# #9599 — `class FileType extends Function` in a package

## Problem

`argparse` was refused as a whole: "class FileType extends the realm global `Function`, whose instances the Prepared path
does not make" (2026-12-25). #9317 serves such a class in a script by putting a constant in place of the name `Function`,
"so that select takes the class"; in a module the name stayed, and select refused the definition, though only an instance
is what the path cannot make.

## Implementation Plan

`heritageRefusal` (`src/ir/classes/prepared-class-refusals.ts`) takes every constructor of the realm. The exception for
the family `function` goes; `super(…)` is the abort that #9317 describes. Acceptance: a module defines the class as Node
does and ends by name at `new` (`tests/issue-7840-prepared-class-values.test.ts`); quality: one condition less, nothing new.

## Result

`argparse` compiles (105 s, 2026-12-25). Its sample call stops earlier, at `require("assert")`, which PR 9316 brings.

## Left out

An instance in a module. All of argparse's actions are functions of the text `return arguments.callee.call.apply(…)`,
with a `super(…)` in the middle of the constructor, so its calls need that next.
