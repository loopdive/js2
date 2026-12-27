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
- `src/ir-option/cut-program.ts`: the cut. Parts are stretches of the order the files run in, by package. A later part
  gets a stand-in for each module it imports, which takes the values from a global that lives until the first line of the
  last part. A value that is taken once is right because its module has run and does not change it later; where that is
  not so, or modules import each other, the stretches are joined.
- `src/ir-option/linked-packages.ts`: compiles the parts, keeps them in the library store, links them.
- `src/compiler/linked-parts.ts`: a part as a module. Only the first starts the library; only the last drains the jobs.
- `src/emit/join-parts.ts`, `src/emit/moved-entries.ts`: joins the sections of the parts with indices moved, by the
  reader of immediates that the encoder's checks use already (`code-immediates.ts`).
- Option `packageLink`, `--package-link`. The default stays `whole-program`: a linked program has other bytes.

Reuses `appendModule`, `evaluationOrder`, the library store and the image choice of #9828. Removes `startClock` (one of two
ways to set the clock's origin) and `ensureLibraryStore`.

Not in this change: a mark in the module that it is not optimized, and its replacement by an optimized build; parts
compiled at the same time.

Acceptance: a linked program prints what the whole one does; after an edit only the part with the edit is compiled; a
program that cannot be cut is compiled whole and says why; default builds keep their bytes.

Quality: the cut knows nothing of Wasm, the join nothing of JavaScript.

## Result

RESULT
