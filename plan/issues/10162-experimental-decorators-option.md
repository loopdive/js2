---
id: 10162
title: "Option experimentalDecorators: run TypeScript's older decorators"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: medium
goal: ir-full-coverage
language_feature: decorators
related: [10131, 9854]
---

# #10162 — TypeScript's older decorators

## Problem

Much TypeScript code (dependency injection, object mappers) has the decorators of `experimentalDecorators`. They get the
prototype, the key and the property descriptor, and parameters can have some. Since #10131 such code is an error.

## Implementation Plan

- The option `experimentalDecorators` (`--experimental-decorators`), as the setting of a `tsconfig.json`. The checker gets
  it too. Only TypeScript files change.
- `src/ir-option/typescript-text/older-decorators.ts` (new): js2 makes JavaScript of TypeScript by edits of the text
  (#9854), so these decorators become calls behind the class. Nothing in the IR changes.
- `TextEdits.textWith` gives the JavaScript of one expression, which a decorator's text moves with.
- Acceptance: programs answer what Node answers with TypeScript's own output; without the option the text stays the same.

## Result

`tests/issue-10162-older-decorators-option.test.ts`: programs with every kind of element and key, replaced classes, namespaces,
default exports and `Reflect.decorate` answer as in Node.

A decorator at a place where it has no meaning (a class expression, a private name, an overload, both accessors) is
TypeScript's own error.

What stays:
- The types that `emitDecoratorMetadata` writes. It needs imports that only types use, which js2 leaves out.
- Code that names a decorated class before there is one, in a computed key or behind `extends`, reads `undefined`;
  TypeScript's output throws a ReferenceError.
- With `skipSemanticDiagnostics` nobody checks where the decorators stand.
