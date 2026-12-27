---
id: 10009
title: "js2 answers all questions about names and types of the program it compiles itself"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: hard
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [9018, 9554, 9750, 9896, 9962, 9988]
---

# #10009 — One checker of js2's own

## Problem

js2 removes the types of a TypeScript file before it compiles it (#9854, #9018). What is left is a JavaScript file, but its
values were still typed by TypeScript's inference, and so were the names in the entry file that js2 writes around a program.
`flow-checker.ts` answered some questions from js2's flow and handed the rest to TypeScript's checker, so every compile made
TypeScript's program, bound it and typed parts of it.

## Implementation Plan

- `isInJavaScriptFile` asks what a file is now, not what its name was: a file without its types is JavaScript.
- `src/checker/own-checker.ts` replaces `flow-checker.ts`. It answers in the form of `ts.TypeChecker`, and nothing stands
  behind it: names from the binder's tables, types from js2's flow, `any` for the rest. One file per question:
  `binder-names.ts` and `global-names.ts` (names, with the globals of all files joined), `module-symbols.ts` (imports and
  exports), `library-members.ts` (members of the built-ins, from the declaration files), `value-types.ts` (what the flow
  finds), `own-types.ts` (the types themselves).
- `bindSourceFile` joins js2's copy of TypeScript's syntax (`scripts/import-typescript-syntax.mjs`), without the methods that
  only an editor calls.
- The flow names the built-in that a member belongs to (`FoundTypes.holderOf`), which TypeScript told from its types.
- A dynamic value that the flow proves a number is stored as one in a compound assignment too (`from-ast.ts`).
- The first pass over the program, which describes its exports and plans its fixed-width numbers, asks the same checker.
  - `exported-values.ts`: what the flow finds of an export whose declaration does not show a function (`const f = make()`).
  - `annotation-types.ts` and `declared-value-types.ts`: the annotations of an export as types. `written-types.ts` (#9896)
    stays the reader for kinds of value, which has no parameters or results.
  - `written-members.ts`: which member an access means, where the source writes the type of its receiver. It answers a
    symbol, not a type, so that `x.v = 300` finds the field `v: u8`.

## Acceptance

- The same names as TypeScript's checker (`tests/issue-9750-names-from-the-binder.test.ts` compares both).
- No question about a type of the compiled program reaches TypeScript.
- Quality: `flow-checker.ts` is gone, and no function asks two checkers.

## Result

No compile makes TypeScript's program, unless the caller asks for type errors (`checkTypes`). The tests run with a
`createProgram` that throws.

- The same bytes as before for 400 exports of `make(k)` (107,851), and the same compile time.
- 274 test262 files, warm, on one machine (2026-12-27): no other verdict; 874 s of compile time instead of 899 s. A small
  program from a cold start: 2.8 s instead of 3.1 s.
- Answers are kept where a program can ask for them along a chain: links of `a.b().c()`, aliases of aliases.

- What a function answers was found with TypeScript's help where a `return` cannot be reached or has no value
  (`return; return 7;`). `propagate.ts` now leaves the first out and knows that the second answers `undefined`.

Different from before:

- A store is refused where the flow leaves open what the receiver is, and the declarations of the receiver lead to a class
  with a fixed-width field of that name, as with `weakMap.get(k)!.v = 300` (`fixed-width-receivers.ts`). A receiver that is
  written as `any` keeps the number as it is.
- `export const p = new Proxy(f, {})` and `export const main = module.main.bind(module)` are left out with a warning.
- In a program that is too large for the flow, exports are functions only where their declaration shows it.
