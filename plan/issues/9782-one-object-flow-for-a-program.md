---
id: 9782
title: "One run of the object flow answers for the types and for the layouts of a program"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
goal: ir-full-coverage
sprint: current
related: [9554, 9445, 9165, 8538]
---

# #9782 — One object flow for a program

## Problem

Since #9554 js2's object flow finds the types of JavaScript files, one file at a time. For the layouts of objects
(`sealed-program.ts`) it runs again, over all modules together. Acorn's module is analysed twice.

## Implementation Plan

- New `src/ir/analysis/object-flow/whole-program.ts`: `programTypes(program, …)` is the flow over all modules of a compiled
  program. It keeps the last flow of each entry, and gives it again only for the same modules, in the same order, with the
  same goal and the same globals of libraries. The limit of calls moves there from `sealed-program.ts`.
- `sealedProgramFacts` asks it.
- `standaloneSourceAnalysis` asks it for the types of each module but the entry, and runs the flow over one file where
  there is no answer: for a library's source, for programs that share a realm, and where the limit is reached.
- The entry keeps a flow of its own. The whole-program flow says that the host may store into its exported variables, so
  they would lose their type.

## Acceptance criteria

- One run for a program of a TypeScript entry and two JavaScript modules with objects.
- The JavaScript corpus compiles to the same bytes; npm packages and Acorn do not grow.
- No second place that sets up a flow over a whole program.

## Result

Measured on 2026-12-26 against main 2263f9e7c2, Node 22, two runs in turns: Acorn with a TypeScript driver compiles in 38.0
and 34.8 s instead of 40.7 and 39.2 s, 2,029,354 instead of 2,029,356 bytes. Five npm files (immer, preact,
marked, redux, uuid) keep their size.

## Not done

Where only one module does more than pass values, `provenTypes` runs a flow over that module first, to prove the types of
parameters. The types come from that one, and the layouts still need a second.
