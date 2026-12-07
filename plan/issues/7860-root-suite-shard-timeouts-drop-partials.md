---
id: 7860
title: "Root-suite gate: a timed-out shard uploads no partial and the job still reports success"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ci
goal: ir-full-coverage
sprint: current
related: [6783, 7518, 3878]
---

# #7860 — A timed-out root-suite shard silently drops ~485 files

## Problem

`issue-tests-shard` (`.github/workflows/ci.yml`) runs `scripts/known-failures-gate.mjs` per shard and uploads the
partial the script writes at the very end. When the step hits its 100-minute `timeout-minutes`, the runner kills it
before the partial exists. The upload step then finds nothing (`if-no-files-found: ignore`). The step is
`continue-on-error` in seed mode, so the job reports **success**. The merged `issue-tests-gate` prints "on disk but
absent from the report (never run)" for every lost file, but its step is `continue-on-error` too, so nothing turns red.
The suite loses about 1/8 of its files per timed-out shard, and nobody sees it.

## Measurements (2026-12-06, the last 15 completed `push` runs of CI on main)

Duration of the "Run and gate root-suite shard N/8" step, in minutes:

| shard | median | max | runs at the 100-min limit |
| --- | ---: | ---: | ---: |
| 1 | 62 | 96 | 0 |
| 2 | 74 | 100 | 3 |
| 3 | 100 | 100 | 11 |
| 4 | 85 | 100 | 3 |
| 5 | 68 | 100 | 1 |
| 6 | 54 | 100 | 1 |
| 7 | 89 | 100 | 2 |
| 8 | 70 | 100 | 1 |

- Only 1 of those 15 runs uploaded all 8 partials.
- Run 47632766908 (main `3751db78`) lost shards 3 and 6: "has timed out after 100 minutes", then "No files were
  found with the provided path: issue-tests-partial-3.json". That is 970 files unscored.
- The medians add up to ≥ 602 minutes of shard time; shard 3's is truncated at 100, so the true total is higher.
  Eight shards therefore average ≥ 75 minutes even if perfectly balanced, so rebalancing alone cannot keep every
  shard clear of 100.

Other `continue-on-error` sites in `ci.yml` (none hides a timeout the same way, listed for review):

| line | job | step | effect |
| --- | --- | --- | --- |
| 667 | quality-lane | Fetch runs/index.json from baselines repo | benign network fetch |
| 963 | issue-tests-changed | Run changed issue test file (advisory) | advisory by design: a red changed file does not fail the job |
| 1107 | issue-tests-shard | Run and gate root-suite shard | **this issue** |
| 1166 | issue-tests-gate | download-artifact | a missing artifact is silent; the coverage check below must catch it |
| 1172 | issue-tests-gate | Gate the merged root suite | seed mode is advisory for the red set, but also swallows "cannot be scored" (**this issue**) |

## Implementation Plan

Changes in `scripts/known-failures-gate.mjs`, `.github/workflows/ci.yml` and `docs/ci-policy.md`. No baseline is added.

1. **Incremental partial.** `runFiles` takes an `onProgress(results)` callback and calls it after every batch and
   every serial re-run. The shard path has one `writePartial` helper, used both by that callback and by the final
   write. A partial is `complete` only when every file of its slice has a result, so a step killed mid-run leaves
   the partial of everything that finished, marked `complete: false`.
2. **In-gate deadline.** `KNOWN_FAILURES_STEP_TIMEOUT_MIN` is set once, at job level, and ci.yml derives the step's
   `timeout-minutes` from it (100). The gate's deadline is 15 minutes before it, so the two cannot drift. After the
   deadline no new vitest invocation starts, and each one's timeout is capped at the time left. A serial re-run the
   deadline cuts off leaves its files unscored, as the batch phase does, rather than recording them as timed-out reds. The partial is
   written to a temp file and renamed, so a kill mid-write leaves the previous partial, not truncated JSON. The files the
   shard never ran stay out of its report. They are already in its `expected` list, so the merge names them
   ("expected by its shard but absent from the report"); no separate `notRun` list is needed.
3. **Loud coverage failure.**
   - `mergeKnownPartials` reports a `complete: false` partial as a run failure.
   - `scoreKnownFailures` makes seed mode fail a run that cannot be scored: an integrity failure or an unexplained
     problem. Seed mode still passes any red set.
   - With that, the merged `Gate the merged root suite` step drops `continue-on-error` on a push to main, where it
     now fails loudly.
   - **The merge queue is the exception.** `auto-park-merge-group-failure.mjs` parks a PR when a queue run has a
     failed job. Queue runs routinely cancel the shards when the group merges first, and the gate then exited 2
     ("MERGE_PARTIALS_DIR … does not exist"), which `continue-on-error` used to hide. So:
     - in `merge_group` the gate job is skipped when `issue-tests-shard` was cancelled, because there is nothing to
       score. On a push to main a cancelled shard (its job timeout) still reaches the gate, which fails;
     - in `merge_group` the merged step stays `continue-on-error`, because a coverage gap there is not the PR's
       verdict and the push run on main is the measurement of record.
   - These jobs are skipped on pull requests, so nothing here can make a PR `UNSTABLE` (#3878).
   - The shard step keeps `continue-on-error` in seed mode: the merged gate is where a lost or incomplete shard
     fails.
4. **Shards: 8 → 12**, still round-robin (`shardSlice`). 602+ minutes over 12 is about 50 minutes per shard, against
   the 85-minute deadline.
5. **issue-6915 leaves the root-suite population** (`ROOT_EXCLUDE`). It runs only under its trusted parent
   `scripts/hooks/run-linear-append-provenance.mjs` (frozen, pinned), which `scripts/hooks/changed-root-tests.sh`
   invokes when a change touches the file (the pre-push hook, and `quality`'s root-tests lane in the merge queue).
   Plain vitest refuses it ("JS2WASM_APPEND_EXPECTED_PROVENANCE is required"), so in this gate it was a permanent
   false red. No run on main covers it, as before: the parent is change-scoped.
6. **A hung file costs at most 3 minutes.** Dispatch run 47648056960 (on `09119529`) produced 11 of 12 complete
   partials:
   - shard 11 drew three files that hang (`issue-287`, `issue-1234`, `generator-yield-contexts`);
   - its first batch spent the 30-minute batch timeout on them;
   - its serial re-ran them with the old `8 min + 90 s × n` budget and hit the deadline with `issue-287` unrun.

   Serial re-runs now run one file per vitest invocation with a 3-minute cap (`KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC`
   overrides it). A file that does not finish is scored red with reason "timeout": it never passes silently, and it
   is never left unscored. This was the lead's choice (b). The three hangers go on the red list as one cluster.
7. **`issue-tests.yml` gets the same deadline.** The lead found its `pull_request` run on `84abc9b0` (run
   47657340365) with shard 11 still going past 112 minutes.
   - **Why it ran long:** that workflow had no step timeout and never set the deadline variable. The per-file serial
     cap (3 minutes per suspect, up to 40 suspects) then had no deadline above it.
   - **Fix:**
     - the shard job sets `KNOWN_FAILURES_STEP_TIMEOUT_MIN: "130"` (the job stays at 150);
     - the step's `timeout-minutes` reads it;
     - the partial upload runs `if: always()`.
   - **No silent gaps:** `scripts/issue-tests-gate.mjs` now records each file its shard did not run as a run-integrity
     error, which stops the merge from banking it. Those files already appeared as red `<not-run>` ids.
   - **Other callers:** the only other gate invocations (ci.yml's merged gate, `issue-tests.yml`'s gate steps,
     test262-sharded.yml's bank) merge partials and run no vitest, so the deadline does not apply to them.
8. **`workflow_dispatch`** on ci.yml, so the shards can be measured on a branch before a change to them lands. Its
   checks land on the dispatched commit, so dispatch on a scratch branch or push to an open PR again afterwards.

- **Tests:** `tests/issue-7860-known-failures-incomplete-shard.test.ts`, 9 rows:
  - seed mode fails a merged run that lost a partial;
  - seed mode still exits 0 for a complete run;
  - an incomplete partial is a run failure;
  - a shard whose step timeout leaves no time before the deadline writes an incomplete partial and fails;
  - ci.yml's and issue-tests.yml's shard steps read their `timeout-minutes` from the job's
    `KNOWN_FAILURES_STEP_TIMEOUT_MIN`;
  - issue-tests-gate records every file its shard did not run as a run error;
  - issue-6915 is outside the root-suite population;
  - a file that hangs when run alone is scored red "timeout", and the next file still runs (real vitest, 8-second cap).
  On main's script and ci.yml the three refusal rows and both invariant rows fail. Existing gate tests stay green: `known-failures-gate` 17/17,
  `issue-7014` 5/5, `issue-7014-integrity` 28/28, `issue-3340` 3/3, `issue-1897` 5/5, `issue-3934` 63/63.
- **Code-quality criterion:** one partial writer, and no second coverage check: an incomplete partial joins the
  existing integrity list.

## Out of scope

- Per-file durations for a duration-balanced split (a follow-up once partials record them).
- The red set itself (`plan/log/root-suite-red-2026-12-06.tsv`).
