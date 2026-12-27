---
id: 9796
title: "The merge queue stops a PR that breaks Temporal, Intl, compiled libraries or linear memory"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [7551, 8759, 9322, 9668, 9679, 9769]
---

# #9796: the merge queue stops a PR that breaks Temporal, Intl, compiled libraries or linear memory

## Problem

The queue's test262 run ends at ES2015 and measures WasmGC only. On 2026-12-26 two faults reached main unseen, and the
full run on 38b896af5 showed them hours later:

- The library compiled ahead was invalid WebAssembly. Temporal passed 0 of 4,603 files and Intl 22 of 3,357. PR 9536
  (#9769) repaired it.
- The worker used an undefined name for linear memory only, so 12,904 of its files failed. PR 9538 repaired it.

## Implementation Plan

- `scripts/library-guard/run.mjs` compiles the library ahead as the full runs do and requires a pass from every file of
  two fixed lists: 24 Temporal and Intl files on that library, and 48 files on WasmGC and linear memory, two of them with
  the text of a library.
- It reuses the full run's parts: `prewarm-test262-realm-library.mjs`, `test262-run-shard.sh`, `TEST262_BESIDE_LINEAR`.
- `quality-lane (library)` runs it, and `quality-lane (library-tests)` runs six root test files with
  `changed-root-tests.sh --run-list`. Both only run for a changed compiler, by the step that serves `speed` and `npm`.
- The queue's shards and their sharing between entries stay as they are.

Quality criterion: no second test262 runner, library builder or root-test runner.

## Result

Measured on 2026-12-26.

- On main b9e4d8837 every file passes. `check:library` takes 4 min 21 s and the root tests 4 min 10 s on 4 cores.
- On c0da3241e, the commit before PR 9536, the first version of the lists (25 and 51 files) fails: all files on the
  library name the invalid function, and 3 files on linear memory name the undefined variable. Those 3 are still listed.
- On CI's runners (run 51983105345) `library` took 7 min 7 s with that first version and `library-tests` 4 min 38 s. The
  slowest other lane took 6 min 2 s. So eight slow files were dropped or replaced by quick ones, which saves about 35 s
  on 4 cores.

In the queue (run of PR 9561) `library` took 4 min 28 s and `library-tests` 3 min 58 s; the slowest other lane 7 min 48 s.

Added in a second PR, once their repairs were on main, for other faults of the same day: `issue-9765-typed-arrays` (typed
arrays on both backends), `issue-9788-exported-functions-without-a-result` (`setTimeout`), `issue-8530-local-records`
and `issue-3518-native-realm-requirements`.

Still red on main 108535604, so left out: `issue-8456-linear-program-passes`, `issue-8891-integer-words`,
`issue-8963-integers-between-functions` and `issue-9091-typed-array-values`. The PRs that repair them can add their line.
`issue-9263-compiled-console` is red for its size limit and takes 160 s, too long for the lane.
