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

## Result (2026-12-27)

- `src/wasm/model/moved-indices.ts` is the table of index fields; the type checker asks for a row when an instruction
  gets a new field. `library-bodies.ts` stores and restores with moved indices, `retypeDefinition` moves supertypes too.
- `src/compiler/neutral-parts.ts` stores a part and joins parts. The last part keeps its places behind the library, the
  earlier ones come behind it, so only those are moved.
- The join happens inside the lowering of the last part, so exports, imports and the checks of the result see the whole
  program. A library function that the joined program does not reach loses its code first (`reachedFunctions`).
- A linked program asks its host for no more than WasmGC does there (`withLibraryHosts`, `neededSlots`). Without that, a
  program without timers imported them and its host tried to wake it.

| Program, linear memory, Node 24, from source, no Binaryen | whole | after an edit, linked |
|---|---|---|
| Acorn and one line | 19.0 s, 809 KB | 7.6 s, 5.0 MB |

What is left of an edit is the compile of the last part (3.8 s) and lowering the runtime library again (3.5 s).

Checks: 10 builds that are not linked for linear memory (WasmGC, linear memory, WASI, library links, linked WasmGC) have
the bytes they had before. 97 programs from the review of #10129 print the same linked and whole, except where
they do so on WasmGC too, and one (`const [a, b] = [1, 2]` with a replaced array iterator) where the whole build is wrong
and the linked one agrees with Node.

Review by a fresh reader (about 60 more programs: BigInt, typed arrays, classes, generators, async functions and errors
across parts, 3,000 calls from the host): no wrong output and no invalid module. Fixed from it: a linked program with
`eval` imported `__random_bits`, which WasmGC does not there; the lowering of a program on a library is a function of its
own for each backend instead of four conditions in `lowerPreparedProgram`; only globals that the library's host slots
added get a zero. Kept: `LibraryEnd` beside `ModuleStart`, because finished modules count imports among the functions.
No library for linear memory is shipped, so the first linked build compiles one (24 s), which docs/cli.md says.
