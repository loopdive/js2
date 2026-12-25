---
id: 9165
title: "Sealed structs in programs of several modules"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9067, 9117, 9150]
assignee: "ttraenkler/claude-unproven-types"
---

# Sealed structs in programs of several modules

## Problem

[8948](8948-sealed-layout-structs.md) to [9150](9150-sealed-classes.md) turn instances into structs with typed fields and
method calls into direct calls. The analysis behind them reads one file and takes it for the whole program, so
`sealedProgramFacts` gives nothing as soon as a program has a second module or an import. A module with a small typed
entry in front of it (`typedEntryProgram`, which every benchmark lane uses) has two.

## Implementation Plan

The analysis takes the modules of the program together, instead of one alone with guesses about the others. An object
that one module hands to another is then as well known as before, and no module needs a check that it leaves the
built-ins alone.

- `src/ir/analysis/object-flow/program-modules.ts` (new): `programModules` says whether the modules can be taken
  together, and what an imported name means. It asks the resolution that the compiler already has (`ModuleExports`,
  `moduleRequests`), not the checker. No facts where
  - a module asks for code that is not in the program, or has an `import()`,
  - modules import each other, or one waits at its top (`await`), so that the statements of two can take turns,
  - a file is a script, or a name that is imported or exported cannot be resolved.
- What code gets otherwise than by an import that names it (`import * as ns`, `export * as ns`, the exports of the
  entry) is handed out, as what one file exports is today.
- `clock.ts`: a moment counts through all files in the order in which they run.
- `evaluation.ts`: an imported name means the symbol of the declaration. `export default X` means `X` where `X` is a
  constant, or a class or function that nothing assigns.
- `source-index.ts`: `indexSources` answers for several files with the index of each.
- `sealed-facts.ts`, `general-uses.ts`, `sealed-places.ts`: walk `known.sources`. The source is no parameter any more.

Acceptance: every program of `tests/issue-9165-sealed-classes-of-modules.test.ts` answers as in the JS engine, and the
same constructors get structs as in one file; random class programs that are split into a module for each class agree;
programs of one file compile to the same bytes.

## Result (2026-12-24)

Each program a JavaScript module with a typed entry in front of it, best of 9 runs in one process on a shared box, base
02be8a29e2 with 9150:

| Program | V8 | before | now |
| --- | --- | --- | --- |
| scheduler with seven classes | 12 to 20 | 589 | 49 ms |
| binary trees | 4.2 | 60 | 5.5 ms |
| six shapes with one method | 2.3 | 12.4 | 3.8 ms |
| five bodies of seven Numbers in an array | 1.2 | 79 | 16 ms |
| Acorn parses 30 kB twice | 6.7 | 61.6 | 50.5 ms |

- Acorn's module shrinks from 1.62 to 1.56 MB. Its compile time went from 77 to 82 s in one run each, side by side.
- Five programs of one file compile to the same bytes as before.
- 55 of 56 random class programs, a module for each class, agree with the engine. The other one traps in one file too: a
  text conversion of an ordinary object (see 9150).

## Review

A review with fresh context (about 50 programs of several modules, each against the engine and the commit before) found
one wrong answer: a class, function or variable at the top of one module was taken for the global of the same name in
the others. The search by name now serves only files without imports and exports, which it was made for. Fixed as well:
an overloaded function that a namespace gives away, and `import Q = P` counts as not known. Points on structure: one
stand-in for "this file alone" (`onlyModule`) instead of four, all reasons to give up in `programModules`, a set instead
of a list of sources, one `isImportBinding`, no second check for a module that waits (`refuseAwaitedModule` has it).
Not taken over: `ProgramFlow` and its parts keep the name `source` for the file that stands for "no place", to spare the
branches that change these files. Old and still open: `import Q = P` traps where `Q` is used.
