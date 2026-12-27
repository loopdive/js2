---
id: 9837
title: "The second try of a slow test262 file gets the time of the first"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: test262
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [1589, 8908, 9668, 9753]
---

# The second try of a slow test262 file gets the time of the first

## Problem

The full run of 2026-12-26 16:52Z (main b9e4d8837a) has 3,352 of 3,357 files of `intl402` as passes. The other five end
with `compile_timeout: timeout (40s)`. They are files of #9753 that make a second realm.

Reproduced locally with the run's setup (4 workers, `TEST262_BESIDE_LINEAR=1`) on five of the eleven files of #9753:

- The first try compiles the file for `standalone` and for `linear` under one ceiling of 120 s and exceeds it.
- The second try compiles for one target, but stops after 40 s. `Intl.DateTimeFormat` with a second realm takes 51 s
  alone on the local machine (71 s beside three other workers), `FallbackSymbol/per-realm.js` the same.

The profile of that compile is flat (no function has more than 2 s of its own), so there is no quick gain in the compiler.

## Implementation Plan

- `tests/test262-shared.ts`: `retryTimeoutMs(lane)` replaces the constant. On the IR path a retry has the ceiling of a
  first try. Linear memory keeps 40 s: about 2,100 files of that run time out there (eight a shard), and a longer second
  try would hold up every shard.
- `tests/issue-6723-standalone-linked-harness.test.ts` reads the name of the constant from the source.

Acceptance: the five files pass locally with the run's setup.

## Result

Measured on 2026-12-26 (base 1085356045), 4 workers with `TEST262_BESIDE_LINEAR=1`:

- The five files: 5 of 5 pass on `standalone` in the second try (26 to 49 s). Before, `DateTimeFormat` and
  `FallbackSymbol` ended with `timeout (40s)`. On `linear` all five still time out, as before.
- Five of the ten staging files with the same message in CI's run compile in 33 to 50 s without linear memory beside them
  and pass, so the longer second try should reach them too.
