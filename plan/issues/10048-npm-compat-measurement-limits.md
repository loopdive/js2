---
id: 10048
title: "Let the large npm performance workers finish within the package entry limits"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [6742, 6851, 8054, 9980, 10041]
---

## Problem

The [December 27 compatibility run](https://github.com/loopdive/js2/actions/runs/52083277201)
at cbabf79eb979 produced 24 verified package reports, but only 11 dynamic
measurements. The workers for Jest, jsdom, Lodash, Tailwind CSS, Three.js and
webpack ran out of time after 120 seconds on both inputs. TypeScript and
Stylelint exhausted the default stack before they could produce a module.
The entry checks already run with a larger stack and a bounded heap. A local
compile of the real ESLint graph took 555 seconds after resolving the loader
(#10029). Passing the entry check alone does not establish that an operation
works, and a larger limit is no evidence of a speedup.

A separate source of timeouts is the history scan. Each focused worker
reconstructs the chart from every historical JSON revision after writing
its partial output, even though only the coordinator uses those points.

## Implementation Plan

- Share the package entry Node flags and timeout with the affected children
  in `scripts/generate-npm-compat-report.mjs`. Honor TypeScript's existing
  catalog override. Keep the two-minute budget for the other workers.
- Keep the child's wall clock, phase markers, timeout diagnostics and
  optimizer budget in agreement. Keep both inputs and the Node oracle.
- Skip history only for partial workers. Retain the optimizer receipt check
  and all history operations when the coordinator publishes a report.
- Test the catalog decisions and run a real focused worker with Git tracing.
  Confirm the partial contains a measured result without history calls.


## Verification

On b2c8ec65867594 with this change, the 20 focused tests in issues
10048, 6851 and 6661 passed. A real dynamic clsx partial under Node
25.9.0 had a positive paired ratio, verified optimization and a skipped
static lane as requested. Git tracing showed a revision lookup and no
read of earlier npm result revisions. The package child still reports
timeouts and failed compilations. Full catalog results must come from
the next refresh.
