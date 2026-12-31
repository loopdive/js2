---
id: 10129
title: "npm packages are compiled once and linked (packageLink: static)"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: tooling
goal: performance
related: [8635, 9188, 9263, 9862, 10100]
assignee: "ttraenkler/claude-recompile"
---

# #10129 — npm packages are compiled once and linked

## Problem

After an edit of a small program on Acorn and Lodash everything is compiled again: 57 s (2026-12-27, main ef1956a9b, from
source, `-O0`). The packages did not change. Reusing single functions (#9188) saves at most a third of a build.

## Implementation Plan

Every part of the program is compiled alone on the same compiled library (#8635). The library's entries come first in a
module, so an index below its end means the same in all parts, and any other only has to move.

- `src/ir-option/module-graph.ts`: what the modules of a program ask of each other, by syntax, and whether an export can
  still change after its module has run.
  What a name leads to answers `src/ir/modules/resolve-export.ts`: the export resolution of the compiler, split from the
  checker that `module-export-resolution.ts` gives it. `src/ir/analysis/later-writes.ts` finds the names that change.
- `src/ir-option/cut-program.ts`: the cut. Parts are stretches of the order the files run in, by package. A later part
  gets a stand-in for each module it imports, which takes the values from a global that lives until the first line of the
  last part. A value that is taken once is right because its module has run and does not change it later; where that is
  not so, or modules import each other, the stretches are joined.
- `src/ir-option/linked-packages.ts`: compiles the parts, keeps them in the library store, links them.
- `src/compiler/linked-parts.ts`: a part as a module. Only the first starts the library; only the last drains the jobs.
- `src/emit/join-parts.ts`, `src/emit/moved-entries.ts`: joins the sections of the parts with indices moved, by the
  reader of immediates that the encoder's checks use already (`code-immediates.ts`).
- Option `packageLink`, `--package-link`. The default stays `whole-program`: a linked program has other bytes.

`src/emit/name-section.ts` holds the one reader and the one writer of function names, which three places had.

Reuses `appendModule`, `evaluationOrder`, the library store and the image choice of #9828. Removes `startClock` (one of two
ways to set the clock's origin) and `ensureLibraryStore`.

Not in this change: a mark in the module that it is not optimized, and its replacement by an optimized build; parts
compiled at the same time.

Acceptance: a linked program prints what the whole one does; after an edit only the part with the edit is compiled; a
program that cannot be cut is compiled whole and says why; default builds keep their bytes.

Quality: the cut knows nothing of Wasm, the join nothing of JavaScript.

## Result

Command line of the built package, `--ir -O0`, Node 24, 2026-12-27, merged with main of that day; seconds:

| Program | Linked, first time | Linked, after an edit | Whole |
|---|---|---|---|
| Acorn, Lodash and a small program | 165 (makes the library too) | 6.9 to 7.1 | 131 to 133 |
| Acorn and a small program | 35 (the library was there) | 6.0 to 6.3 | 19 |

Both forms print what Node prints. A linked file is larger (16.1 instead of 7.7 MB with Lodash, 4.3 instead of 1.3 MB without) and starts
later (0.39 instead of 0.19 s, 83 instead of 14 ms).

18 programs compiled whole have the bytes they had before. About 110 programs written for two reviews print the same linked
and whole, among them packages that freeze the global object, share a namespace object, make patterns at run time, or replace built-in
globals: the parts are told which globals any of them may replace (`globalsReplacedBy`), as a whole build would find them.

Limits: `packageLink` is for WasmGC. While packages start, `Reflect.ownKeys(globalThis)` shows `__js2ProgramParts`. The report on slow
code covers the last part only.
