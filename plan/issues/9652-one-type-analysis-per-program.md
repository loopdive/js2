---
id: 9652
title: "The object flow runs once per program instead of twice"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [9445]
related: [9065, 8948, 9165, 9647]
---

# The object flow runs once per program instead of twice

## Problem

`provenTypes` runs the object flow before the final checker, `sealedProgramFacts` runs it again for the classes. On
`claude/train-speed-2` (30c49eb86e, 2026-12-26) Acorn as one file takes 7.8 s for the first run and 0.6 s for the second,
which stops early; of 47 s in all.

The first run also assumed less: it took the program for a library, so every function that nothing calls was handed to
unknown callers. With `isCompiled`, as the second run has it, it takes 3.8 s.

`standaloneSourceAnalysis` dropped `guardsKeys`, so a guarded build ran the first analysis although `provenTypes` refuses it.

## Implementation Plan

- `typesOfProgram` in `object-flow/known-types.ts` runs the flow with `isCompiled` and keeps the answer by the source
  file; `takeTypesOfProgram` hands it over once, if the program has that one file and the same goal.
- `provenTypes` calls the first, `sealedProgramFacts` the second, and runs its own flow only for a program of several
  modules. `provenTypes` leaves before the flow for a library, a program on one, and guarded keys.
- A module behind an entry that only passes values keeps the flow as it was: with `isCompiled`, the host could store in
  the variables it exports, which it cannot.
- `standaloneSourceAnalysis` passes the whole goal on.
- Later: programs of several modules, which need the exports before the final checker.

## Acceptance criteria

- The 805 programs of `scripts/prepared-byte-identity.mts`, Octane and Acorn keep their bytes.
- The analysis of Acorn takes at most half the time.
