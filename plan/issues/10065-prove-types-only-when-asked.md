---
id: 10065
title: "The types of a program are proven once, not again for the text before dead code is taken out"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: performance
area: checker
goal: performance
parent: 9375
related: [9375, 9577, 9199, 9336]
assignee: "ttraenkler/claude-recompile"
---

# #10065 — The types of a program are proven only when somebody asks for them

## Problem

A build on the Prepared path analyzes a program at least twice: first the texts as written, to find what nothing reaches
(#9577) and which modules cannot be linked (#9199), then what is left of them. Each analysis proves the types of
parameters and results over the whole program. For Acorn 8.15 one proof takes about 2 s of a build of 24 s, and that of
the first analysis is thrown away.

Its only readers in the first analysis were the linking and the search for deferred modules. Both ask what a name means,
not which type it has.

## Implementation Plan

- `MultiTypedAST.checker` and `.program` are made at the first question (`src/shared/lazily.ts`).
- New `MultiTypedAST.names`: the checker that answers from the binder's tables (`boundNames`), without proven types.
  `prepared-module-linking.ts` and `deferred-modules.ts` ask that one. A program that has a call of `import.defer()`
  still asks for the types.
- A graph with realm libraries is proven before its libraries are marked, as before (#9178).

Acceptance: the same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn; the first analysis
of a program without evals and `import.defer()` proves nothing; no second way to analyze.

## Result

- The bytes are the same for all of them.
- Acorn 8.15, Node 24, three pairs in turn: first build 27.0 → 25.1 s, second build in the same process 24.4 → 23.7 s
  (means; single runs differ by up to 3 s).
- An analysis of Acorn keeps as much memory as before (46 MB after a collection).
- Programs whose evals are written into their text are still proven twice: the rewrite asks for types.
- `tests/test262-prepared-entry.test.ts` expected a type error of a JavaScript file, which #9818 took out. It now asks for
  one of a TypeScript file.
