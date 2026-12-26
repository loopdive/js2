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
  program. It keeps the last run for each entry, and gives it again only for the same modules, in the same order, with the
  same goal and the same globals of libraries. The test whether layouts can come of a program, and the limit of calls, move
  there from `sealed-program.ts`.
- `sealedProgramFacts` and `standaloneSourceAnalysis` both ask it.
- `standaloneSourceAnalysis` runs the flow over one file where there is no answer: for a library's source, for programs that
  share a realm, where no layout can come of the program, and where the limit is reached.
- A module that hands out variables other than by a named import keeps a flow of its own: the entry with its exports, and
  one that is imported as a namespace. The flow over the program takes such a variable for one that anybody writes, so it
  would lose its type. The first version did that, and loops over such variables ran 2 to 7 times slower.

## Acceptance criteria

- One run for a program of a TypeScript entry and two JavaScript modules with objects.
- The JavaScript corpus compiles to the same bytes; npm packages and Acorn do not grow.
- No second place that sets up a flow over a whole program.

## Result

Measured on 2026-12-26 against main of 17:00Z, Node 22, two runs in turns: Acorn with a TypeScript driver compiles in 25.8
and 26.5 s instead of 30.0 and 29.6 s, 1,998,502 instead of 1,998,504 bytes. All 178 programs of the review, most of several
modules, have the same size and answers as on main, and 400 functions without layouts take the same time (13.0 s).

## Not done

Where only one module does more than pass values, `provenTypes` runs a flow over that module first, to prove the types of
parameters. The types come from that one, and the layouts still need a second.
