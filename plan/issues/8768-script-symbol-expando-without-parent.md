---
id: 8768
title: "A Script's `o[Symbol.x] = function () { this.y = … }` crashes the TypeScript checker, because the binder gives the symbol no parent"
status: done
completed: 2026-12-22
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: checker
language_feature: symbols
goal: ir-full-coverage
sprint: Backlog
related: [7806, 7824, 7846, 8526]
---

# #8768 — one missing parent behind three crash issues

**Repaired on main by #8526** (`src/checker/program-type-checker.ts`), with the cure planned below, before work on this issue
began. Checked 2026-12-23 on main 295ffe8b08: the program below, the one with the species and their variants compile and answer
as Node does. The programs of #7824 and #7846 have the same cause but were not run again; both issues are still open and need that
check. No other work is left here. `tests/issue-8526.test.ts` has the program below, in a file and in a function.

## Problem

```js
var o = {};
o[Symbol.iterator] = function () { this.i = 0; return this; };
```

On main 6fa09e99ad (2026-12-23, `test262-prepared-entry.ts` with the runner's options) the compiler throws
`IrProgramDriverInvariantError: Cannot read properties of undefined (reading 'flags')`. The review of #8696 found it as
`Array.prototype.constructor[Symbol.species] = function (n) { this.n = n; }`. Neither `Array` nor the species matters: any
object does, where the key is a unique symbol and the body stores into `this`.

These work: a body that only reads `this`, an arrow, a class, the function in parentheses or in a variable, the key in a
variable, and `A.prototype[Symbol.iterator] = …`.

It is the crash of #7806 (done), #7824 and #7846 (open), asked by a third caller: here the type of `this` in the body.

## Cause

TypeScript 5.9.3, without js2: `getSemanticDiagnostics` and `getTypeAtLocation` throw on the same file in the plain
checker. For an assignment with a computed key the binder calls `bindAnonymousDeclaration`, which sets
`symbol.parent = container.symbol`. The container is the source file, and only a module has a symbol. In a Script the parent
is `undefined`, and `getLateBoundSymbol` passes it to `getMembersOfSymbol`, which reads its flags. That is also why the same
line works in a module and inside a function.

## Implementation Plan

- One function in `src/checker/`, called at once after `ts.createProgram`, before the first question (the semantic
  diagnostics are one): it takes the checker, which binds the files, and gives every symbol named `__computed` without a
  parent in a JavaScript Script one empty container symbol (`flags: 0`) as parent. `getMembersOfSymbol` then answers "no
  members" and `getLateBoundSymbol` the symbol itself.
- Callers: the three `getTypeChecker()` sites of `src/checker/index.ts`, the two of `src/checker/language-service.ts` and the one of
  `src/runtime-eval.ts`.
- It catches nothing and skips no proof (the rule of #7806): the checker answers every question about the function.
- Goes: the guard for function and class expressions in `walk` (`src/ir/dynamic/source-dynamic-provenance.ts`, #7806). Its
  second half, an `=` is its right operand, stays: it has a reason of its own.
- Closes #7824 and #7846.
- `symbol.parent` is internal to TypeScript. One place writes it, and a test with the plain checker says whether a new version
  still needs it.

Tried 2026-12-23 in a script on the plain checker, 15 shapes (the ones above and those of #7806, #7824 and #7846). As it is,
the type of the function throws in ten of them. With the parent none throws, and the types are right, e.g.
`(h: any) => string` for the `toPrimitive` of #7846.

### Acceptance

- The program above, the one of the review and the programs of #7824 and #7846 compile on every entry those issues name and
  answer what Node answers.
- `scripts/prepared-byte-identity.mts` and the sample corpus: no byte changes.
- Compile time: the walk over a large Script (acorn's script form) is measured.
- Quality: one place, no question at the callers whether a node is such an assignment.
