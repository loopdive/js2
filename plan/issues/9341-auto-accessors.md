---
id: 9341
title: "Prepared path: auto-accessors of classes (accessor x)"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9317]
related: [9161]
---

# Auto-accessors of classes

## Problem

`class C { accessor x = 1; }` was refused by name. Two test262 files use it
(`class/elements/syntax/valid/grammar-field-accessor.js` of statements and expressions).

## Implementation Plan

An auto-accessor is a private field with a getter and a setter over it, which the class lowering serves already. So
`src/ir/classes/auto-accessor-text.ts` (new) writes those members into the source, as edits of the rewrite that writes
known eval texts (`prepared-inlined-evals.ts`). `Function.prototype.toString` keeps the source as it was, since that
rewrite records its edits; the getter and the setter, which have no text, answer a NativeFunction's. The accessors are
written also where the eval texts are not, and not inside a text that an eval edit replaces. No unit without a syntax node is needed.

## Result

Both files pass.

## Limits

Refused as before: an auto-accessor with a decorator or a modifier of TypeScript, one with a computed key, one whose
initializer is an anonymous function, and one inside an eval text or an argument of `eval`. The rewrite runs where the eval rewrite does, in the entry that the test runner and the Prepared tests use.
