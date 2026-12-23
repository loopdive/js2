---
id: 8614
title: "test infra: load the compiler prebuilt in the vitest suites instead of transforming it in every run"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: infra
area: ci
language_feature: n/a
goal: maintainability
assignee: "ttraenkler/session-l"
---

# Load the compiler prebuilt in the vitest suites

## Problem

A vitest run of any test that imports the compiler spends about 25 s before the first test: vite transforms the ~2,500
files of `src/` again in every run, and vite-node evaluates them again in every fork. Related: #3452 caches packages and
the compiler bundle between CI jobs, #1393 is the content-hash cache, #973 looked for state that leaks between compiles
and found none.

## Measurements

2026-12-22, main 0c28e608, 4 cores, 16 GB, Node 25.9. CPU is the whole process tree (cgroup `cpuacct`), CPU s / wall s.
Median of three runs unless the row says otherwise. The machine is a shared cloud container, so it is not fully quiet.

| Case                                                        | Today         | One process for several files | Prebuilt compiler                 |
| ----------------------------------------------------------- | ------------- | ----------------------------- | --------------------------------- |
| Equivalence shard 1/8 (35 files, 389 tests, 4 forks)        | 555.9 / 173.9 | 281.7 / 91.5                  | 368.2 / 98.6 (prototype, 1 run)   |
| Root sample (44 files: every 120th, one left out; 3 forks)  | 514.0 / 171.3 | 276.6 / 97.2                  | 426.6 / 124.8 (1 run)             |
| One file with a one-line compile                            | ~31 / 25.4    | not applicable                | 4.8 / 3.6 (first build 16.2 / 7.3) |
| Pre-push, `issue-2038` and `issue-1728`, one vitest each    | 84.0 / 36.4   | 42.7 / 33.9                   | not measured yet                  |

The file left out of the root sample is `issue-8083-prepared-array-from`, which alone takes 330 s.

Loading the compiler is 161 of the 556 CPU s of the equivalence shard and 160 of the 514 CPU s of the root sample; the
transform in vitest's main process adds 43 and 70.

The table's last column is a prototype. The implementation, on main 7220feeb, old and new alternating, median of three:

| Case                         | Old, CPU / wall | New, CPU / wall | CPU  | Wall |
| ---------------------------- | --------------- | --------------- | ---- | ---- |
| Equivalence shard 1/8        | 569.8 / 181.6   | 505.9 / 137.2   | -11% | -24% |
| Root sample (44 files)       | 575.7 / 192.3   | 490.0 / 145.7   | -15% | -24% |

The CPU of the same run varied by up to 23% (new shard 1: 413 to 509), so the CPU gain is approximate.

Verdicts per test, old against new:

- equivalence shard 1: 389 tests, none differ. Shards 2 to 8: the gate finds no new regression in any of them.
- the 44 root files: 385 tests, none differ.
- 168 more root files, with the 37 that stay on the sources: one differs, `issue-1389.test.ts`. It imports `./src/index.js`,
  which exists only because vite falls back to the project root, and the plugin did not follow that. Fixed; the 46 files
  that import `src/` that way or without an extension: 427 tests, none differ.

The root suite has 5,315 files. All of them were loaded without running their tests (291846b9): three fail, and the same
three fail without this change (`issue-1438`, `issue-863`, `map-set-basic`). Verdicts outside the samples are not compared.

### Runs that ask for a single fork

Several CI jobs pass `--poolOptions.forks.singleFork=true`. Vitest does not hand that flag to `projects`, so each file
now gets its own process. That is needed: Node keeps the prebuilt modules loaded for the life of a process, and module
state would pass from file to file (forced with `--no-isolate`, the new isolation test fails). It is also faster than the
old single fork (2026-12-22, main 7220feeb, CPU / wall in seconds):

| Case                                   | Old           | New          | Verdicts that differ |
| -------------------------------------- | ------------- | ------------ | -------------------- |
| 15 pinned issue tests, median of three | 159.1 / 115.9 | 130.3 / 87.4 | 0 of 276             |
| linear, C-ABI and SIMD files, one run  | 92.4 / 78.6   | 81.9 / 59.6  | 0 of 243             |

### Test262 through this config

Chunk 28 of 40 of the ES5 IR job, with the environment of the merge queue, once with each config: 224 files and 224
verdicts both times (215 pass, 5 compile errors, 4 fail), none differ.


## Implementation Plan

- `scripts/lib/prebuilt-src.mjs` writes one CommonJS file per source to `.test-src/` with esbuild (3 s for all, only
  changed files afterwards, by content hash) and holds the vite plugin that sends a test's `src/` imports there. Node
  loads these files itself.
- One file per source, not a bundle: tests import internal modules and must meet the instances the compiler uses.
- CommonJS, not ES modules: with ES modules 13 tests failed, because `vi.spyOn(namespace, "export")` cannot replace the
  export of a native ES module.
- `vitest.config.ts` has two projects with the same settings. Test files that call `vi.mock`, `vi.doMock` or
  `vi.resetModules` (37 today) stay on the sources, because vitest can replace only modules vite transforms.
- Watch mode and coverage runs stay on the sources.

### Acceptance criteria

- No test changes its verdict: all eight equivalence shards and a root sample, compared per test. Any file that does is
  named here.
- An outdated prebuilt file is never served: `tests/issue-8614-prebuilt-src.test.ts`.
- One module holds the build and the plugin; the config holds no copy of its settings.

### Not in this change

- One process for several files halves the CPU again on the equivalence shard, but such a process reaches about 2 GB
  after 12 to 17 files and has to be restarted by memory.
- Workflow files: a CI shard builds `.test-src/` itself in about 3 s, so no workflow change is needed for the gain.
