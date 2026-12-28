---
id: 10208
title: "A large file is cut into parts that are compiled apart"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: tooling
goal: performance
related: [10129, 10172, 10212]
assignee: "ttraenkler/bundle-lane"
---

# #10208 — A large file is cut into parts that are compiled apart

## Problem

`--package-link static` compiles packages apart, but a bundle is one file. One of 1 MB takes 417 s and 6 GB.

## Implementation Plan

- `src/ir-option/file-cut.ts`: which piece has each top-level statement. The code that runs at once keeps its order. A
  function goes to the first piece whose code that runs at once names it, directly or through other functions, because it can
  be called before its place in the text. So no piece names a function of a later one.
- `src/ir-option/file-pieces.ts`: the text of the pieces. Values that stay as they are get taken when a piece starts. Other
  names of another piece are reached through accessors of the piece that declares them, also before it has run (`undefined`
  for a `var`, an error for the others). Functions keep their text (`ownTextMark`).
- `src/ir-option/large-files.ts`: the program with its large modules cut; `cut-program.ts` then treats a piece as a package.
- Not cut: a module with direct `eval`, `with`, decorators, `import.meta` or `using` of its own; one in an import circle; one
  whose exports change in another piece; one where a function that reaches a changing name of another piece starts in a way
  that `ownTextMark` does not know; and a file that is no module.
- `linked-packages.ts`: the pieces are one more form on the way back to the user's text (`FileOrigins`). The result of the last
  part stays as it is, because a changed one loses its unsupported code and its performance report.

Code quality: a piece is a module like any other for `cut-program.ts`, so nothing after it knows of pieces but their names.
`file-cut.ts` decides, `file-pieces.ts` writes. Removed: the check of words before a function in `ownTextMark` for `static` alone.

Acceptance: a cut module does what the whole one does; compiled at the same time (#10212) a large bundle builds sooner.

## State

Works from end to end. 22 bundles made by esbuild (Acorn, Lodash, Prettier, React, Three.js and others) and 12 written programs
do the same whole and cut in Node. A bundle of 1 MB in 4 pieces, linked by the command, behaves as before (2026-12-27, Node 24,
`-O0`): a recorded session takes 1.07 s against 1.01 s whole. One piece after the other took about 11 minutes with 3.3 GB, so
this needs #10212 before it pays. After an edit outside the bundle: 118 s.

Open: a review; the ratchets; `file-cut.ts` and `linked-packages.ts` meet #10172 and #10212; a bundle of CommonJS packages (React,
TypeScript) has its code in few large functions, which stay whole; after an edit of the file all its pieces are compiled again.
