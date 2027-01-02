---
id: 10335
title: "Gate every Test262 edition in the merge queue"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: ci
area: ci
goal: correctness
related: [7551, 8864, 9061]
assignee: "ttraenkler/codex-test262"
---

# Gate every Test262 edition in the merge queue

## Problem

The [reviewed merge group](https://github.com/loopdive/js2/actions/runs/52256173380/artifacts/18034333490)
reported 20,816 passing files through ES2015. The configured upper bound excludes later editions from the required
pre-merge comparison. The project lead requested coverage of all editions on 28 December 2026.

## Implementation Plan

- In `scripts/test262-current-edition.json` and `scripts/test262-edition-scope.ts`, make the gated scope include
  every numbered edition from the pinned suite, including future additions. Keep the website's selected edition
  independent. Preserve separate coverage for the non-edition parts of the corpus.
- Check the queue, protected tests and full measurement workflows together. Compare files against a compatible
  baseline, including on the transition from the old scope. Retain the completed-edition floors and reject
  incomplete results. Make the coverage visible in the report and update the CI documentation.
- Exercise the real path selector on the pinned checkout and test later-edition losses, missing rows, the
  narrower historical artifact and the partition between gated, protected and remaining tests.

## Result

The required `merge shard reports` check selects all numbered editions, including the draft and any newly
classified editions. Direct pushes and manual queue checks use the same path. The website retains its separate
ES5 figure. A same-commit full report still needs an exact path match, and keeps its high-water and edition floors.

On the [pinned corpus](https://github.com/tc39/test262/tree/3bdf15a6e251c469fea90cc613486b84272785a7)
at `ea111ca3a8317f`, the selector found 54,111 test files.

| Scope | Files |
| --- | ---: |
| Historical queue, ES5 and ES2015 | 20,816 |
| Added ES2016 through ES2027, including 912 draft tests | 22,046 |
| New queue total | 42,862 |
| Proposals, staging, ECMA-402 and unclassified | 11,249 |

When the earlier artifact is narrower, the gate retains its verdicts and timeout watch and fills missing rows
from the protected history plus newer full measurements of main. Gaps on the unchanged pin fail the transition.
The protected lane discards only rows moving to the queue. At the sampled runs it still covered 11,238 files.

## Verification

- Replayed the [full measurement](https://github.com/loopdive/js2/actions/runs/52240483517) against the
  [old gate](https://github.com/loopdive/js2/actions/runs/52258446678) and pass history. All 42,862 rows
  had comparisons. Injecting one ES2027 failure returned exit 3. Restoring the two halves reproduced all
  54,111 original JSONL lines byte-for-byte after sorting. These checks replayed artifacts from different
  commits and did not compile the corpus locally.
- Replayed a protected artifact against its own remaining 11,020 rows with no spurious losses. A separate
  comparison against the later full run still reported two staging regressions between those measurements.
- The recorded compile and execution times, distributed by the runner's weighted assignment over 100 shards
  at four workers each, estimate 9.7 minutes median and 11.1 minutes for the heaviest shard before setup.
  The shard timeout stays at 40 minutes. A shared optional Temporal library now serves queue runs and rechecks.
- Scoped tests exercise workflow selection, timeout and floor rules, completeness, the edition transition,
  the protected lane and publication of the separate site figure.
