---
id: 9211
title: "CI measures test262 for linear memory on the IR path once a day, and the site publishes it"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: medium
task_type: infrastructure
area: ci
goal: ci-hardening
---

# #9211 — test262 for linear memory on the IR path

## Problem

The IR path compiles for WasmGC and for linear memory, but CI measures test262 for WasmGC only
(`target: standalone`). The website is to offer a switch between the two (#9212), so linear memory needs figures.

The test262 worker could not measure it. A linear program compiled and ran, but the worker compared the program's
target with the physical one, which is `standalone` for both, and refused every row.

## Implementation Plan

- `scripts/test262-prepared-request.mjs`: a request's target names its backend, as in `src/target-profile.ts`;
  the reports carry the requested target. This removes the second place that spelled the rule.
- `scripts/test262-worker.mjs`: a linear program on the Prepared path takes the rules of the standalone lane (the
  module initializer runs after instantiation; a host import is a failure).
- `test262-sharded.yml`: `measurement_target` gains `linear`. It is a full IR measurement on at most 20 runners,
  with its own artifact name, run title and concurrency group. Nothing in the merge queue waits for it.
- `scripts/test262-ir-site-refresh.mjs`: one more lane. WasmGC stays at every two hours, linear memory is measured
  once a day, and only if something that can move a result has landed.
- `scripts/test262-ir-site-measurements.mjs`, `scripts/build-pages.js`: publish it under `results/ir/linear/`, with
  the file names of the WasmGC lane. A missing measurement is an `unavailable` status, never a zero.

Acceptance: the WasmGC plan, artifacts and published files stay as they are; the same tests give the same verdicts
apart from real differences between the two backends.

## Result

Local run on main 41d010ca3, 2026-12-25, 117 files drawn at random from the corpus, same options as a CI shard:
each file reported by both lanes has the same verdict (91 of 97 pass). Compiling for linear memory takes about 1.4
times as long, so a daily run costs about 2,000 runner-minutes (estimate from the 1,414 of the WasmGC run).

Tests: `scripts/test262-ir-pages-artifacts.test.mjs`, `scripts/test262-ir-site-refresh.test.mjs`,
`scripts/test262-prepared-frontend-report.test.mjs`, `tests/test262-prepared-entry.test.ts`.
