---
id: 8908
title: "test262 on the IR path: the runner supplies the Temporal library"
status: done
completed: 2026-12-24
assignee: ttraenkler/session-temporal
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: implementation
area: testing
language_feature: temporal
goal: ir-full-coverage
sprint: current
related: [8373, 8647, 8909]
---

# #8908 — The test262 runner supplies the Temporal library

## Problem

The compiler can give a program that names `Temporal` our library (#8373), but nobody hands it the library. In the
last full IR run (main cbb0964c, 2026-12-23, run 51482961439) 4 of the 4,611 Temporal rows pass.

## Implementation Plan

1. `scripts/lib/temporal-library.mjs`: the code that joins `src/stdlib/temporal/` into one text, moved out of
   `tests/helpers/temporal-library.ts`, which re-exports it. One TypeScript call over the joined text replaces one per
   module; the output is the same text.
2. `scripts/test262-realm-libraries.mjs`: the registry's row for Temporal, as plain data. The worker passes it with
   every prepared request; the compiler decides per program whether it joins.
3. `scripts/build-test262-cli.mjs`: the npm package has no `src/stdlib/`, so its worker carries the text.
4. Time limits of the IR path only (`tests/test262-shared.ts`): 120 s per compile instead of 30 s, 40 s for the retry
   instead of 10 s. The legacy path keeps its limits.

Accepted when a sample of Temporal files passes in the official runner at CI's settings, a program that does not name
Temporal compiles to the same bytes, and a full IR run in CI shows no pass lost and shards below the job's 40 minutes.

## Measurements (2026-12-24, 4 cores, 4 workers, 1,024 MB heap each)

32 Temporal files drawn at random, `TEST262_COMPILER_PATH=ir`, standalone:

| compile limit | pass | compile_timeout |
| ------------- | ---- | --------------- |
| 30 s          | 15   | 17              |
| 120 s         | 32   | 0               |

Compile time beside three other workers: median 33 s, p90 39 s, maximum 43 s. Alone: about 8 s, or 22 s with
`temporalHelpers.js` (1,477 of the 4,603 files). Linking the library costs a worker 0.2 s once.

Estimated cost in CI: 8 to 9 minutes for each of the 102 shards, which took 7 to 12 minutes in run 51482961439.

## Result

The runner supplies the library. The full CI run on this branch is recorded in the pull request.

## Left

- #8909 makes these programs smaller.
- The failures the full run shows.
