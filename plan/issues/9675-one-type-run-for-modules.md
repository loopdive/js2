---
id: 9675
title: "The modules of a program share one type run before the final checker"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
depends_on: [9445, 9652]
related: [9165, 9173, 9637]
---

# The modules of a program share one type run before the final checker

Request (project lead, 2026-12-26): what the compiler knows of the whole program is used up to the finished Wasm.

## Problem

The object flow ran before the final checker only for a program with one file that does more than pass values. A program of
several modules got what `number-parameters.ts` proves, and a second flow for sealed classes whose types nobody else saw.

## Implementation Plan

- `provenTypes` asks `programModules` for the modules and runs the flow over all of them. `typesOfProgram` keeps the
  answer with its set of files, and `sealedProgramFacts` takes it over.
- Where `programModules` refuses (a dynamic import, a script, a module that is missing), all stays as it was.
- `knownClosures` looks at the literals of all modules, since a call in one can reach a literal in another.
- A method of a prototype gets no form of its own. Without this rule Acorn with its driver took 31.4 instead of 20.8 ms:
  21 methods left what `prototype-method-targets.ts` follows, and no function of the program kept its receiver caches.

Acceptance: the 805 proving programs and Octane keep their bytes; Acorn is not slower.

## Result

2026-12-26, against `claude/one-type-flow` (c491918264), WasmGC:

| Program | before | after |
| --- | --- | --- |
| Acorn with its driver, ms, both orders | 19.5 and 21.0 | 19.4 and 20.9 |
| Acorn with its driver, bytes | 1,715,694 | 1,714,387 |
| Compile time of that, s, one run each at the same time | 40 | 40 |
| Two modules that pass objects and numbers, bytes | 46,005 | 28,231 |
| The same, ms, two runs | 210 and 247 | 216 and 194 |

One test of proven types now finds more: a text handed to a function of another module is known as a text.
The 805 programs and six Octane programs have the same bytes.

## What is left

A large program whose layouts are hopeless used to end the flow early (`whileLayoutsArePossible`). It now runs to the end,
because the types are of use without the layouts.

A Python file that calls a TypeScript function took what it answers as any value. With the types of all modules known, a
function can answer a text or a number of its own type, so `fromJavaScript` (`src/frontend/python/imported/join.ts`) first
brings the answer into the form for any value (tests/issue-9520-python-uses-typescript.test.ts found it).

### Large packages (2026-12-26)

The step limit of #9445 (200,000 followed calls) now also holds for the run before the final checker when a program has
several modules. A run that gave up is remembered, so the sealed classes do not start the same analysis again. A program
of one file is still analysed to the end, as before.

## Replaced built-ins (#9700)

Contains #9700: with one run for all modules, a module that replaces the array iterator or `Math` would otherwise
spoil the types of the others. `tests/issue-9675-types-of-modules.test.ts` has a program for it.
