---
id: 9329
title: "A top-level generator of a module runs on the IR path"
status: done
completed: 2026-12-25
assignee: ttraenkler/claude-node-path
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8038, 8386, 9227]
---

# #9329 — `function*` in a program with `import` or `export`

## Problem

`compile(source, { ir: true })` of any program with an `import` or `export` made a top-level `function*` throw when it was called:
"its generator objects need its function object's prototype". Each generator object is linked to the `prototype` of its function
object, so the declaration needs a home for that object. In a program of several modules (the `ir` option adds a bridge module to
every one) a home was only given to constructors, and a generator is none.

## Implementation Plan

`declarationsReadAsValues` in `src/ir/functions/function-declaration-values.ts` alone decides it. Drop the condition that a
declaration in a program of modules is a constructor: `canHaveHome` already asks what a home needs, and the home of an async function
or a generator is made as in a Script. A generator without a name (`export default function* () {}`) needs its object too, so its arm
moves out of those that need a name.

## Result

`tests/issue-9329-generators-in-modules.test.ts`: both failed before.

Still open, all as before:

- some import cycles do not compile, with or without generators ("module binding … has no exact typed storage");
- a generator in an import cycle, or one whose name is assigned to (`g = function* () {}`), still has no such home and throws.
