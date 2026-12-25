---
id: 9554
title: "IR: JavaScript files compile without TypeScript's type checker"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: l
complexity: L
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
language_feature: types
es_edition: multi
goal: ir-full-coverage
related: [9382, 4218, 4410, 4411]
depends_on: [9382]
assignee: "ttraenkler/claude-drop-typescript"
origin: "Project lead, 2026-12-25: drop the `typescript` dependency, in five steps. This is the second."
---

# #9554 — JavaScript files compile without TypeScript's type checker

## Problem

The Prepared path hands TypeScript's checker to every analysis, also for files without a type annotation. It asks two
kinds of question: which declaration a name means, and which type a value has. Only the first has an exact answer in
JavaScript. The second is inference, which js2 does itself (`src/ir/analysis/object-flow`).

## Measured (2026-12-25, head fab4ca5e1, Node 22)

Programs are those of `tests/fixtures/prepared-proving-programs.json`.

| Trial | Result |
| --- | --- |
| Names found over the tables of TypeScript's binder (`locals`, `symbol`), no checker, every third program | same symbol as the checker in all of about 10,300 lookups; member, label and export names were not tried |
| No type from the checker: only literals, `undefined`, `typeof` and templates have one, every fifth program, `.js` only | 101 of 103 programs compile, as with the checker, none with an aborted function |
| The answers of 96 small programs with that trial, on both backends together | as without it |
| Size of the 103 modules together | 302 kB with the checker, 443 kB without; 6 modules make up the difference |

The six grow because `y = y + 1` of a module variable is a sum of unknown values without a type, so the module gets
the code that joins texts. js2's own flow knows that it is a number. A second trial let `knownTypes` answer for
expressions, declarations and results where the checker's type was asked, on two fifths of the `.js` programs:

| | With the checker | Own flow |
| --- | --- | --- |
| Programs that compile | 204 of 206 | the same 204 |
| Programs with an aborted function | 0 | 1: a call of a parameter in a program without function values |
| Same bytes | | 173 of 206 |
| Size of all modules | 583 kB | 602 kB, all but 1 kB of it in one program (`var r` that starts as `undefined`) |

## Implementation Plan

1. `src/checker/source-names.ts` (new): the declaration of a name, from the binder's tables. It returns the binder's own
   symbols, so the 188 places that compare symbols do not change. `FileBinder` (`src/checker/binder.ts`) keeps to the
   legacy oracle and goes with it.
2. `src/checker/source-type-checker.ts` (new): the part of `ts.TypeChecker` that the Prepared path asks (about 20
   methods), over 1 and the types js2's flow finds. `AnalyzeOptions` hands it the flow, as it does `provenTypes`, so that
   `src/checker` does not import `src/ir`. The flow runs once per file: `provenTypes` already has it.
3. `programTypeChecker` is the only place that takes a checker. It gives the new one to a program whose own files are all
   JavaScript.
4. The two programs above: a `var` that starts as `undefined`, and a call in a program without function values.
5. The types of built-ins come from the library files until a table replaces them; that is a separate change.

### Acceptance criteria

- The `.js` programs of the corpus compile as before, and no module grows by more than 5 %.
- The speed programs are as fast as before.
- The merge queue's test262 editions lose nothing.
- Code quality: no analysis learns which checker it asks, and no second name resolution is added beside 1.
