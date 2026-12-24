---
id: 8912
title: "The equivalence shards take equally long, and no test file outlasts them"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [7565, 6785, 8796]
---

# #8912: the equivalence shards take equally long, and no test file outlasts them

## Problem

`equivalence-gate` is a required check of the merge queue and ends about 330 s after the start of a group (median of 32
queue runs, 2026-12-23 20:11Z to 2026-12-24 06:50Z). It waits for the slowest of eight shards. The test step takes 206 s
in shard 4 and 203 s in shard 7, but 60 s in shard 8 (medians of the same runs).

- vitest's `--shard` gives every shard the same number of files, whatever they cost.
- Two files are longer than a balanced shard: `issue-7166-sort-reverse-identity.test.ts` (177 s in run 51517277249) and
  `issue-7164-generated-sweeps.test.ts` (153 s).

## Implementation Plan

- `scripts/lib/balanced-shards.mjs`: splits a file list by recorded time, longest file first onto the lightest shard.
- `scripts/equivalence-gate.mjs`: a shard runs the files of that split instead of vitest's. The times are in
  `scripts/equivalence-times.json`, written by a full run with `--record-times`. A file without a time counts as short,
  so a new file needs no entry, and an outdated entry only costs balance.
- The two long files are split by their `describe` blocks, without a change to a test.
- `ci.yml`: the merge job checks out all of `scripts/`. It listed two files, so the new module was missing there and
  the first merge group failed (run 51539646857, after all eight shards had passed).

Every check stays: the merged gate still fails when a file on disk is missing from the reports, and the passing floor and
the file count are the same.

Acceptance: every file is in exactly one shard, the split files report the same tests with the same results, and all
shards pass.

## Result

Measured 2026-12-24 on 4 cores with Node 25.9.0, base `93444e9a1`.

| | Before | After |
| --- | --: | --: |
| longest test file | 253 s | 78 s |
| file time in the fullest shard | see the CI medians above | 1/8 of the suite, within 6 % |

The five files report the same 578 tests as the two before, each with the same result. The time saved in the queue shows
only after the merge.
