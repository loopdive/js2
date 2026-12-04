---
id: 7707
title: "CI gap: src-only PRs redden untouched root tests unseen (issue-tests detector blind, queue runs changed files only)"
status: blocked
created: 2026-12-03
updated: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ci-hardening
blocked_by: owner-decision
related: [3008, 7518, 7558, 7705, 7706]
---

# Root tests go red on main unseen

Between 2026-11-28 and 2026-12-02 seven src-only merges reddened 18 rows in six root test files (#7705, #7706).
Nothing reported it:

1. **The queue** (`ci.yml` `quality-lane` root-tests shards, `scripts/hooks/changed-root-tests.sh`) and the pre-push
   hook run only the root test files a PR adds or modifies (#3008, #7558). None of the seven PRs touched these files.
2. **The post-merge detector** (`.github/workflows/issue-tests.yml`, full root suite in 12 shards against a baseline in
   `loopdive/js2wasm-baselines`) has failed every completed run since at least 2026-11-30 before its diff.

Status `blocked`: plan only. The four decisions below belong to the project owner (CI cost); nothing is implemented
until they are made.

## Implementation Plan

Measurements: run 46952196604 (head 1f3712bc, 2026-12-02); local timings on d61e7403, 2026-12-03, 4 cores.

### (a) Make issue-tests.yml reach its diff

- **Evidence.** Gate job 143836821472 exits 2 on 12 `RUN ERROR … [vitest-worker]: Timeout calling "onTaskUpdate"`
  (shards 1 ×2, 2 ×2, 4, 6 ×2, 8, 9 ×5). All 12 shards finished, and the partials hold complete results:
  3582 failing / 59028 passing ids.
- **Cause (inferred).** A file blocks its fork's event loop past birpc's fixed 60 s with a synchronous compile. The
  error names no file, so `unaccountedRunErrors` (`scripts/known-failures-gate.mjs`) passes it on, and
  `scripts/issue-tests-gate.mjs` refuses every unattributed error before the diff.
- **The #7518 bisection cannot locate it.** The error depends on load: it reproduces at 75 files but in neither half
  (shards 4, 8), and shards 1 and 2 spent the 900 s budget on a timed-out half. Narrowest range: shard 6, issue-3343 …
  issue-341 (38 files). Suspects by their long test timeouts: issue-3369-project-runner, 3369, 3370, 3390 (inferred).
- **Proposed fix.** When every file of a batch has ended, record exactly this RPC timeout as a printed integrity
  warning, not a refusal, and do not bisect it. Any other unattributed error, and this timeout in an incomplete
  batch, still refuses. This mirrors `--dangerouslyIgnoreUnhandledErrors` in `changed-root-tests.sh`.
  Files: `scripts/known-failures-gate.mjs` (classify), `scripts/issue-tests-gate.mjs` (carry warnings through the
  partials and `mergePartials`), `tests/issue-7014-integrity.test.ts` (pins: complete batch + timeout → diff runs;
  incomplete batch + timeout → refused). Risk: a different error with the same first line would be hidden.
- **Second blocker: stale baseline.** `issue-tests-baseline.json` (js2wasm-baselines a336b48) lists 1403 known
  failures, 958 of which now pass; the partials show ~3277 new failing ids in 997 files. The first unblocked run would
  report ~3.3k "regressions", which `--update-on-decrease` cannot absorb. Needs a one-time reviewed re-bank after a
  check that the ids are not a naming drift.
- Latest-wins concurrency cancels most push runs (13 of the last 15 completed; a full run takes ~3 h), so verdicts
  come mostly from the cron.

### (b) Pin Prepared-path agreement files in the queue's root-tests lane

- **Rule.** A reviewed manifest, `scripts/prepared-agreement-pins.json` (not a glob, which would admit red files).
  `changed-root-tests.sh --list` adds it when the merge-base diff touches `src/ir/**` or the named seams
  (`src/codegen/registry/imports.ts`, `src/checker/oracle.ts`), deduplicated against the changed files; the existing
  3-way shard split carries it. `select-changed-issue-tests.mjs` reads the same manifest, so the lists cannot drift.
- **Candidates.** 126 files: `issue-7354-*`, `issue-7487-*`, `issue-7579-*` and every importer of
  `tests/helpers/prepared-node-agreement.ts`. 21 were red at 1f3712bc; #7705 and #7706 green 5 of them. A red pin
  parks every IR PR, so the rest must be fixed or left out.

| File (hook invocation, alone) | s | State at d61e7403 |
|---|---|---|
| issue-7487-prepared-literal-function | 39 | red (fixed by #7705/#7706) |
| issue-7354-fa-function-values | 36 | red (fixed by #7705) |
| issue-7354-o1-define-property | 110 | red (fixed by #7705) |
| issue-7354-t2-typeof-standard-globals | 30 | red (fixed by #7705) |
| issue-7354-l0b-statements | 39 | red (fixed by #7705) |
| issue-7579-array-literals | 270 | red (fixed on main by #7716) |
| issue-7354-f1-function-expressions | 29 | green |
| issue-7487-function-source-text | 29 | green |

- **Cost.** Measured: 8 files, 582 s (mean 73 s, median 38 s). Estimate: all 126 ≈ 153 min serial, ~25 min more per
  shard and past the 20-files-per-shard cap: not viable. A curated core of ~15 green files ≈ 6 min per shard
  (estimate). Alternatives: a separate `ir` lane, or pins chosen by the touched `src/ir` sub-directory.

Acceptance: (a) a complete run with only RPC timeouts reaches its diff and names new failures; (b) a src/ir-only PR
that reddens a pinned file parks in the queue. Code quality: one manifest read by both selectors; no new workflow job
unless decision 3 asks for one.

## Open decisions (owner)

1. Accept the RPC timeout as a warning when the batch is complete, or make the suspect files yield.
2. Re-bank the issue-tests baseline once (a) lands; who reviews the ~3.3k-id diff.
3. The (b) manifest's size and per-shard time budget (suggested: ~15 green files, ~6 min per shard); who greens or
   drops the remaining red candidates.
4. Which selector owns the manifest (`changed-root-tests.sh` or `select-changed-issue-tests.mjs`).
