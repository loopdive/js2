---
id: 10172
title: "Linked npm packages for linear memory: parts are kept in the neutral form and lowered together"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: tooling
goal: performance
related: [8635, 9840, 10129, 10160]
assignee: "ttraenkler/claude-recompile"
---

# #10172 — Linked npm packages for linear memory

## Problem

`packageLink: "static"` (#10129) joins finished WebAssembly, which works only where indices are all that has to move. In a
module for linear memory, addresses of constant objects, type numbers and table slots are constants in the code. A
program for linear memory is therefore compiled whole.

## Measurement (2026-12-27, branch of #10160 on main 95f5e2ddc, from source, `-O0`, Node 24)

Acorn and a small program for linear memory: 21.1 s. The step from the neutral program (`neutral-program.ts`, the form
before a backend is chosen) to linear memory takes 1.7 s of it, for 3,194 functions, and the passes over the closed
neutral program 4.9 s. So what costs time lies before the neutral form, and nothing has to be moved in finished code.

## Implementation Plan

A part is kept as its neutral bodies and joined there. The backend sees one closed program and numbers it as ever.

- `src/compiler/library-bodies.ts` stores the bodies of a library that way already (#9840). It becomes the store of any
  neutral entries: those of a library, and those of a part behind the library's end. No second format.
- New `src/compiler/neutral-parts.ts`: joins the library and the parts. Indices below the library's end stay, others
  move by one distance per kind (type, function, global, tag), as in `src/emit/moved-entries.ts`. Which field of an
  instruction holds which kind of index is one table over `NeutralInstr` that the type checker holds complete.
- `linked-packages.ts`: cutting, the store and the fallback stay. Only the join is chosen by the target.
- `presentLibrary`: a library that asks its host keeps neutral bodies too. They are taken before `withHostSlots`, and the
  joined program gets the host's services as a whole program does. The refusal of `asksHost` with `besideLinear` goes.
- The joined program is closed, so the same path serves `wasi` and native programs later.

An optimized build can run the passes over the closed neutral program on the join (4.9 s). The passes over the IR do not
see across parts there; that needs the IR in the package, an issue of its own.

## Acceptance criteria

- The programs of `tests/issue-10129-package-link.test.ts` print the same for linear memory, linked and whole.
- Acorn and a small program after an edit: less than half of the time of a whole build.
- Programs that are not linked keep their bytes on both backends.
- One format for stored neutral bodies, one table of index fields, no second cutting or store.
