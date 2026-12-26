---
id: 9854
title: "js2 itself makes the JavaScript of a TypeScript file"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir-option
goal: ir-full-coverage
sprint: current
related: [9018, 9270, 9554, 9818]
---

# #9854 — TypeScript files become JavaScript without TypeScript's transpiler

## Problem

On the IR path a TypeScript program is compiled as the JavaScript it stands for. js2 had TypeScript write that
JavaScript (`ts.transpileModule` in `src/ir-option/javascript-program.ts`), which needs its transformers, its printer and
its source maps. Dropping the `typescript` package leaves only the parser, so js2 has to do this step itself.

## Implementation Plan

- `src/ir-option/typescript-text/` makes the JavaScript by edits of the text. The rest of the text stays as it is written.
  - `erase-types.ts` walks the tree and takes out what is only a type.
  - `holders.ts` and `enum-values.ts` write `enum` and `namespace` as the objects they stand for, and put the values of a
    `const enum` in the place of its uses, also in other files.
  - `class-members.ts` writes parameter properties out, `module-syntax.ts` the imports and exports that stay.
  - `text-edits.ts` keeps what is left the program it was: names stay two words, a statement stays ended.
- What JavaScript has nothing for is one predicate, `src/shared/type-only-syntax.ts`. `checker/type-hints.ts`, which erases
  types on trees, uses the same one.
- Which imports and exports are only types is the answer of `erasedModuleSyntax` in `src/shared/module-requests.ts`, which
  the checker lane already uses. The second version of that question in `javascript-program.ts` goes.
- Places in the made text lead back to the source by the edits (`edited-text.ts`), not by a decoded source map.

No question about types is asked, only what a name stands for. Answering that from js2's own tables is the next step.

## Acceptance

- The TypeScript programs of the proving corpus compile to the same bytes by `compile(…, { ir: true })`.
- TypeScript's own test files give the program that TypeScript makes of them.
- `ts.transpileModule` and `ts.decodeMappings` have no use in `src/ir-option/`.
- Quality: one predicate for erased syntax, one for erased module names, no file over 300 lines.

## Result

Measured on 2026-12-26 against main (`611d14cef`):

- 276 of 276 TypeScript programs of `tests/fixtures/prepared-proving-programs.json` have the same result, 267 of them with
  the same bytes and 9 with the same refusal.
- TypeScript 5.9.3's test programs (`tests/cases/compiler` and `tests/cases/conformance`), each file compared as a tree with
  what `transpileModule` makes of it: 12,693 are equal, 190 differ. I went through them: they are invalid programs
  (`abstract` members with a body, `?` in an object literal), names that only the whole program shows to be types,
  constants of other files, which js2 puts in place, and other numbers in made-up names (`M_1` for `M_2`).
- The step takes about a fifth of the time: 7.4 instead of 35.8 s for these files.
- A review with fresh context ran 200 more programs in Node. It found eight faults, all repaired and most of them in the
  test: a namespace with an `enum` of its own name, `const enum` behind `export *` and read from JavaScript, and
  statements that no semicolon ends. Every such statement gets its semicolon now, instead of a guess where it needs one.

A `const enum` that a JavaScript file of the program can import stays an object as well. As with `tsc`, passing it on by
`export { K } from` does not count.
