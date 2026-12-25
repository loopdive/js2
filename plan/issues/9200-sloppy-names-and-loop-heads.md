---
id: 9200
title: "Prepared path: `let`, `eval` and `arguments` as sloppy names, and `in` in the head of a `for`"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2018
goal: ir-full-coverage
sprint: current
related: [8269, 8722, 9062]
---

# #9200 — Sloppy names and loop heads

## Problem

31 test262 files, mostly `for await` (ES2018), did not pass on the Prepared path (CI row file of main 3c1422984,
2026-12-25). Four causes:

- TypeScript's parser reads `if (x) let⏎{}` as a declaration, although a declaration cannot stand there.
- It refuses `for ([x = "a" in o] of y)`: it keeps the head's ban on `in` inside the brackets.
- `for await (async of …)` was an early error; the grammar bans `async` only in the head without `await`.
- `({ eval } = …)` and `[arguments] = …` in sloppy code found no binding, or were refused as writes that the lowering
  does not store, which it does.

## Implementation Plan

- `src/checker/misread-syntax.ts`, called by `parseUserSource`: parse with a stand-in of the same length, then give the
  node its meaning and the file its text back. Positions and the text of functions stay.
- `src/compiler/early-errors/node-checks.ts`: the rule on `async` asks for no `await`.
- `src/ir/prepared-program/program-source-units.ts`: the candidates of a shorthand property come from its value symbol,
  by the same search as every other name; its separate arm goes.
- `src/ir/analysis/ast-scope.ts`: a target of a pattern or of a loop head rebinds `arguments`, like the target of `=`.

Acceptance criteria: the files pass; the 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes; no
lexing of our own beside TypeScript's.

## Result

30 of the 31 files pass, nine of them ES5 and ES2015 files. Open:
`for-await-of/ticks-with-sync-iter-resolved-promise-and-constructor-lookup.js`, which counts the lookups of `constructor`
in AsyncFromSyncIteratorContinuation (§27.1.6.4). The lowering awaits the value once and never the result's own promise,
so the second lookup is missing; that needs a runtime helper which answers a promise of its own.

Tests: `tests/issue-9200-sloppy-names-and-loop-heads.test.ts`.
