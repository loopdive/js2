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
  two fixed lists: 25 Temporal and Intl files on that library, and 51 files on WasmGC and linear memory, two of them with
  the text of a library.
- It reuses the full run's parts: `prewarm-test262-realm-library.mjs`, `test262-run-shard.sh`, `TEST262_BESIDE_LINEAR`.
- `quality-lane (library)` runs it, and `quality-lane (library-tests)` runs six root test files with
  `changed-root-tests.sh --run-list`. Both only run for a changed compiler, by the step that serves `speed` and `npm`.
- The queue's shards and their sharing between entries stay as they are.

Quality criterion: no second test262 runner, library builder or root-test runner.

## Result

Measured on 2026-12-26 in a container with 4 cores.

- On main f4a1cc3f1 every file passes, in 4 min 54 s with the library's compile.
- On c0da3241e, the commit before PR 9536, the run fails: all 25 files on the library name the invalid function, and
  3 files on linear memory name the undefined variable.

Left out because they are red on main b9e4d8837 for other faults of the same day. Add each once it is green:
`issue-8530-local-records`, `issue-3518-native-realm-requirements`, `issue-9263-compiled-console` and
`issue-8456-linear-program-passes`.
