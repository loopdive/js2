---
id: 10208
title: "A large file is cut into parts that are compiled apart"
status: done
completed: 2026-12-28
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
related: [10129, 10172, 10212, 10274]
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

## Result

Measured on 2026-12-28 on Node 24 and 4 processors, `-O0`, one run each, on main 54cb14dc71 with #10212 and #10274. The bundle has
1 MB, and a recorded session of it answers as in Node.

| Bundle of 1 MB | Time | Memory |
| --- | --- | --- |
| whole | 584 s | 7.0 GB |
| in parts, first build on a computer | 331 s | 5.5 GB |
| in parts, the compiled library already there | about 240 s (from the start of the first part) | |

- Pieces of 125,000 characters: with 250,000 the build waited 264 s for the slowest one (354 s in all, against 314 s in the same
  hour). A fourth thread and a lower guess of the memory changed nothing: the processors are busy.
- 18 bundles made by esbuild (Acorn, lodash-es, Marked, Hono, Prettier, web streams, React, Three.js, plain and minified) do the same
  whole and cut into 2, 5 and 17 pieces in Node.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as on main.
- Also fixed: a linked program lost the warnings about unsupported code of its last part.

Limits: a bundle of CommonJS packages has its code in few large functions, which stay whole. After an edit of the file all its
pieces are compiled again. In stack traces and error texts a name of another piece reads `js2Names…`.
