---
id: 8931
title: "The test262 runners of the merge queue set up only what they use"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-28
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [3914, 7537, 8818, 8912, 8913]
---

# #8931: the test262 runners of the merge queue set up only what they use

## Problem

The test262 chain decides how long a green merge group takes: it ends after 351 to 357 s (median of the queue runs from
2026-12-23 20:11Z to 2026-12-24 06:50Z). About 45 s of every shard are setup, and one merge group has 48 shards:

| Step | Seconds |
| --- | ---: |
| `detect test262-relevant changes`: full checkout for one `git diff` | 14 |
| shard: checkout | 11 to 21 |
| shard: Node, pnpm and a 480 MB package cache | 14 |
| shard: `pnpm install` and the bundles | 10 |
| `merge complete IR standalone measurement`: Node, pnpm and `pnpm install`, to use one package | 19 |

A test262 runner uses 111 of the installed packages (272 MB of 1.6 GB). Most of the rest is Deno, Bun and the
playground's editor.

## Implementation Plan

- `scripts/prune-node-modules.mjs <package>...` reduces an installed `node_modules` to the named packages and what they
  depend on.
- `setup-node-pnpm` gets the input `test262`. With it the action restores the reduced `node_modules` from a cache
  (73 MB); on a miss it installs everything and reduces it. The install steps of the callers go away.
- The change detector checks out `scripts/` only, and git loads other files when a diff needs them.
- The IR shards leave out the folders no shard reads (`plan`, `docs`, `website`, `dashboard`, other tests).

"Setup Node and pnpm (cached)" stays a step of its own: auto-park reads its name to tell a setup failure from a verdict.

## Result

Shard 7 of 400 of the gated scope (49 tests), with the reduced checkout and packages against the full ones: same
verdicts and same error texts. The time in the queue is measured once a merge group has run with it.

## Interrupted sparse checkout on 2026-12-28

The [checkout of shard 39](https://github.com/loopdive/js2/actions/runs/52321998741/job/161823256112)
lost the connection fetching a missing blob after the initial fetch succeeded. The shared measurement lost that shard
before the test runner started. Repeat a failed checkout once with the same revision, submodules and sparse paths.
A second failure still fails the job. The runner and the completeness checks run unchanged.
`tests/issue-3522-test262-shard-completion.test.ts` covers the retry boundary.

## Acceptance criteria

- `tests/issue-8931-prune-node-modules.test.ts` holds what is kept and what is dropped.
- The setup of an IR shard takes less than 30 s (median) in the merge queue, with the cache filled.
