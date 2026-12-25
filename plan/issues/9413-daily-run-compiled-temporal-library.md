---
id: 9413
title: "The full CI measurement compiles the Temporal library once and hands it to its shards"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: infrastructure
area: ci
language_feature: temporal
goal: ir-full-coverage
sprint: current
related: [7551, 8759, 8864, 9061]
---

# The daily run uses the compiled Temporal library

## Problem

Every shard of the full IR measurement compiles the Temporal library from its text for each file that names Temporal, twice per
file. 6,713 files name it. The library compiled once (#8759) saves about 30 % of that: 1,156 s against 814 s for 72 sampled files
(2026-12-24, main cce0ff544b). Applied to all, that is an estimate of about 2 to 3 runner-hours per run on four workers, not a measurement.

## Implementation Plan

- `test262-sharded.yml`, job `compile-realm-library`: builds the library with `prewarm-test262-realm-library.mjs` and uploads it.
  It runs for the daily run and for a dispatched full standalone run.
- The IR shards fetch it. `scripts/check-test262-realm-library.mjs` loads it as a worker does, and only then the shard sets
  `TEST262_REALM_LIBRARY=compiled`.
- **Nothing depends on it.** A failed build, upload or fetch, or a library of another compiler bundle, leaves the shard on the
  text, as before, with a warning. The verdicts are the same both ways, so shards may differ. That replaces the earlier
  plan of #8759 to stop the measurement.
- **The merge queue does not wait.** The job has no `needs:` and its `if:` asks only for the event, so a queue run skips it at once.

Quality: the check reuses `compiledSupplies`, so shard and worker cannot disagree about path or format.

## Result

- Pinned by `scripts/test262-ir-pages-artifacts.test.mjs` and `tests/issue-7551-job-skip-propagation.test.ts`.
- Tried on this branch (main f3964aa1de, 2026-12-25), honest oracle, four workers of 1 GB as on a runner: the check says no without
  the file and with a cut one, and yes after the build (27 s, 6.3 MB). 26 Temporal files: the same verdicts both ways (25 pass; one fails
  on main either way), sum of compile times 307 s on the library, 488 s from text.
- The effect on a whole run is to be read from the first daily run after the merge. Shards wait for the job, about two minutes,
  and the whole run needs fewer runner-minutes.

## Not in this change

`test262-protected.yml` measures ever-green tests after each merge, with eight shards. It could take the library the same way.
