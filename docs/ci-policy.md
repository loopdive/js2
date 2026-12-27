# CI Policy: branch protection and required status checks on `main`

This document is the source of truth for the GitHub branch-protection ruleset
applied to `main`. It exists so the configuration is **auditable in version
control** rather than buried in repo settings UI.

Changes to this file MUST be paired with a corresponding settings change in
GitHub (via the admin script in `scripts/enable-branch-protection.sh`, or
manually in the Settings → Rules → Rulesets UI). The script reads its payload
from this file's spec and is the supported way to apply the ruleset.

Related issues:

- #1525 — this policy and the admin script.
- #1391, #1393 — staleness / drift escalation history.
- #1246 — `test262-differential.yml` (historical; deleted with the JS-host lane, #8057).
- #1214, #1216 — `benchmark-refresh.yml` PR-gate history.

---

## 1. Required status checks on `main`

A PR cannot merge until every check listed here reports `success` or
`skipped` for the PR's head SHA, and the merge queue then re-runs them for
real on the merged tree.

**Where each check runs (#7558, owner decision 2026-11-27).** The merge queue
is the only authoritative gate. On `pull_request` only `cla-check` and
`cheap gate (main-ancestor + lint)` run — typecheck + lint, ~1 min, and only
when the PR touches a test262-sharded path; otherwise `test262-pr-stub.yml`
publishes the cheap gate as a green stub, so a docs- or tests-only PR gets no
typecheck at all on the PR;
`quality` and `equivalence-gate` report `skipped` (ci.yml's `changes`,
`quality-lane` and `quality` jobs carry `if: github.event_name != 'pull_request'`, everything
else follows through `needs`); `merge shard reports` and `check for test262
regressions` are green no-ops, published by `test262-sharded.yml` or, for a
path-excluded PR, `test262-pr-stub.yml`. The one other PR-triggered run is
`issue-tests.yml`, and only when a PR changes that detector's own five
machinery files. In `merge_group` all six run in full.
Fast feedback before the queue comes from the pre-push hook (`.husky/pre-push`:
typecheck, lint, format, ratchets, size budgets, issue-id gates, the compiler
boundary inventory and the changed root test files, each alone). Forks have no hook: their only real
validation is the queue, which an external PR reaches only by a deliberate
maintainer enqueue (`auto-enqueue`'s author-trust gate). Accepted price: a
broken PR is found in the queue, costs one queue run and is auto-parked.
Rollback: revert #7558.

### Required-checks list (paste into GitHub UI verbatim)

The string in the left column is the **exact** GitHub check name that must
appear in the branch-protection "Required status checks" list. Names are
case-sensitive and whitespace-sensitive.

**Re-verify this table against the live ruleset rather than trusting the date
on it** — it drifted once already (`linear-tests` was listed here as required
for months while the ruleset had six contexts without it, #3934):

```sh
gh api repos/loopdive/js2wasm/rules/branches/main \
  --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]'
```

Enforcement lives in a repo **ruleset**, not classic branch protection — the
classic endpoint (`gh api repos/loopdive/js2wasm/branches/main/protection`) answers
`404 Branch not protected`, which is not the same as "unprotected". Verified
2026-08-01; the ruleset returned exactly the six rows below.

| Check name                          | Workflow file                           | What it gates                                                                                                                                                                                                                                                                                |
| ----------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cheap gate (main-ancestor + lint)` | `.github/workflows/test262-sharded.yml` | fast pre-flight: lint + typecheck on the PR branch (cheap reject before running the test262 matrix)                                                                                                                                                                                          |
| `merge shard reports`               | `.github/workflows/test262-sharded.yml` | **merge queue (#7551):** the IR-path current-edition gate — fails on any pass → not-pass of the current edition against the base commit's IR measurement (a first `compile_timeout` is listed, not gated, #7537). **Push to main (#7537):** the completed-edition check (label and alarm, no gate). **Daily full run / dispatch:** aggregates the 102 legacy standalone shards (daily) and runs the legacy gates (standalone net guard #1897, high-water floor #2097, per-edition ratchet), which there detect regressions after the fact — see §3 |
| `quality`                           | `.github/workflows/ci.yml`              | lint, format check, typecheck, IR fallback budget (#1376), planning-artifact regen, issue integrity (#1616) on the merged tree; merge queue and push only (#7558 — the stale-base dup-ID check #2530 moved to the pre-push hook); runs as parallel `quality-lane` jobs that `quality` aggregates (#7563)                         |
| `equivalence-gate`                  | `.github/workflows/ci.yml`              | merges the equivalence shards and fails if the shard baseline regresses                                                                                                                                                                                                                      |
| `check for test262 regressions`     | `.github/workflows/test262-sharded.yml` | green no-op since the JS-host Test262 lane retired (#8057; the host CI is preserved on branch `js-host-mode`). It used to run the js-host rolling-baseline net diff (`scripts/diff-test262.ts`). It stays required and always publishes its context; the standalone and IR gates run in `merge shard reports` |
| `cla-check`                         | `.github/workflows/cla-check.yml`       | self-hosted CLA-acceptance gate (#1660): internal authors and bots are exempt; external humans must have affirmative CLA acceptance recorded                                                                                                                                                 |

### Optional / informational checks (NOT required to merge)

**What a pull request runs before the queue (#9619):** the cheap gate also runs the ratchets of the queue's `ir` and
`ratchets` lanes (`scripts/hooks/quality-ratchets.sh --all`, under a minute), and, unless the PR is a draft,
`quality-lane (root-tests, n/3)` runs the root test files the PR changes on its merge with main. Neither is a verdict
of its own in the ruleset, but the enqueue sweep skips a PR with a red one and waits for a running one. The push hook
runs the same checks; many clones do not have it installed.

None of the following runs on a pull request (#7558): the `ci.yml` jobs
run in `merge_group` and on push, the path-filtered lanes on push to `main`
only (detected after merge). A failure here does not block a merge.

| Check name                                                 | Workflow file                                 | Why it isn't required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linear-tests`                                             | `.github/workflows/ci.yml`                    | Runs the linear-backend (`tests/linear-*.test.ts`), C-ABI (`tests/c-abi.test.ts`) and SIMD (`tests/simd*.test.ts`) suites — the 20 files that had no CI job before #2139. **Documented as required until 2026-08-01 while never being in the ruleset (#3934).** `ci.yml`'s own `changes` job already treats it as optional (it skips it on docs-only PRs). If it should gate, promote it deliberately — ruleset and this document together.                                                                                          |
| `issue-tests`                                              | `.github/workflows/ci.yml`                    | #4448 — runs the `tests/issue-*.test.ts` and `tests/ir/*.test.ts` files the PR itself touches, plus the pinned set in `scripts/select-changed-issue-tests.mjs`. Until this existed, NO check ran that suite at all: `equivalence-gate` runs `tests/equivalence/`, `quality` runs lint/ratchets/named files, the test262 jobs run conformance, `linear-tests` runs the linear subset. A file could therefore be **born red** (#4430's `issue-3529-selector-preclaim` was) or go red later (`6203320a` reddened three of its tests, invisibly, for two days). Not required, and split in two: the **pinned** step is fatal (those files are verified green on main, so a failure is a real regression), the **changed** step is `continue-on-error` because the suite is **not clean on main today** (a #4448 sample found 8 pre-existing failures across `issue-3522-ir-class-compile-once`, `issue-3529-dataflow-outcomes`, `issue-3529-integration-preflight`) and a red non-required check makes the PR `UNSTABLE`, which `auto-enqueue` skips outright (#3878/#3904) — stranding a PR behind an already-red test would be worse than the gap being closed. Grow the pinned list as files are verified green; promote the job to required once the suite is clean. **#3521 R2-T1** added `tests/ir/*.test.ts` to the advisory selector and pinned six R2-named files there (`fnctor-abi`, `fnctor-admission`, `fnctor-argument-projection`, `fnctor-producer`, `inline-small`, `phase3c` — 44.8 s together, measured 2026-09-02); the directory had no selector match at all, which is how `cb733cde37` and `0f42c1fde4` reddened two files unseen. Both of those commits are src-only, so it is the **pinned** half that catches that shape; the advisory half selects on changed *test* paths, so a src-only PR that reddens one of the 13 unpinned green files is still invisible. It stays non-required: `tests/ir/counted-string-append-provenance.test.ts` (13/29, #3518) is still red on main. **#6783** supersedes both halves once `scripts/issue-tests-baseline.json` is seeded: `issue-tests-gate` (next row) runs every one of these files fatally; until then the changed step stays advisory.                                     |
| `root-suite / issue-tests-gate` (+ `issue-tests-shard (1..12)`) | `.github/workflows/root-suite.yml`, called by `ci.yml` | #6783 — the **whole** root suite (`tests/*.test.ts` minus `linear-*`/`c-abi`/`simd*`, the test262 chunk/shard runners and issue-6915, which runs only under its provenance parent from `scripts/hooks/changed-root-tests.sh` when a change touches it, plus `tests/ir/*.test.ts`; ~4,400 files) as a per-file known-failures ratchet, `scripts/known-failures-gate.mjs` against `scripts/issue-tests-baseline.json`. Sharded 12 ways (#7860; `equivalence-gate` style, #6785); a missing, duplicated, cross-commit or incomplete partial, or a file that reached no report, fails it, in seed mode too, on a push to main (#7860; advisory in the merge queue, where a failure would auto-park the PR). **When it runs (#8546):** on main one run at a time, a waiting merge is replaced by a newer one; in the merge queue only once the baseline is seeded. **REQUIRED-AFTER-SEEDING** — see §7: until the post-merge bank seeds the baseline it runs in seed mode (prints the proposed red list and exits 0 unless the run cannot be scored; the shard step is `continue-on-error`), so it cannot make a PR `UNSTABLE`; from the first seeded commit it enforces. |
| `test262 PR stub — detect relevance`                       | `.github/workflows/test262-pr-stub.yml`       | Decides which workflow owns the three test262-sharded context names on this PR. Not required — but note a non-green NON-required check still blocks merge indirectly by making the PR `UNSTABLE`; see §1's "Reading a PR's check state".                                                                                                                                                                                                                                                                                          |
| `test262 standalone shard 1..102` | `.github/workflows/test262-sharded.yml`       | Individual shard results feed into `merge shard reports`, which is the required check. Individual shard failures are visible for diagnosis but the aggregated signal is what gates.                                                                                                                                                                                                                                                                                                                                               |
| `measure-and-gate`                                         | `.github/workflows/benchmark-refresh.yml`     | Same-run benchmark regression gate. Currently informational at the branch-protection level, but the workflow itself fails on substantial PR regressions (§6 below). Promote to required once the expanded suite has a longer stable signal window.                                                                                                                                                                                                                                                                                |
| `porffor-source-native-canary`                             | `.github/workflows/porffor-source-canary.yml` | #3478 — explicitly initializes only the pinned optional Porffor gitlink, then compares real-source JavaScript, production linear-Wasm, and sanitizer-instrumented Porffor-C under both allocator policies. Advisory and push-to-`main` only (#7558), so the optional submodule cannot become a required queue dependency.                                                                                                                                                                                                           |
| `semantic-sanitizers`                                      | `.github/workflows/porffor-direct-ab.yml`     | #3482 — relevant pushes to `main` (#7558; formerly PRs) execute all four native rows: both plain direct-Porffor rows must reproduce their pinned UBSan misalignment finding, while both JS2 rows must remain sanitizer-clean with exact output. Expected direct safety failures are evidence, not skips. Advisory and absent from `merge_group`; its separate optimized job runs only by `workflow_dispatch`, uploads complete evidence without a performance threshold, and never auto-updates results.                                                        |

### Reading a PR's check state — three facts that have each caused a wrong call

**1. A SKIPPED required check SATISFIES the requirement.** A job skipped by its
own `if:` still publishes a check run, with conclusion `skipped`, and branch
protection accepts it. On a docs-only PR `equivalence-gate` skips via `ci.yml`'s
`changes` path filter and the PR still reports `CLEAN`. So **do not verify
readiness by counting six `SUCCESS` conclusions in `statusCheckRollup`** — you
will not find them, and you will wrongly conclude the PR is not ready. Read
`mergeStateStatus`, which already accounts for this.

The distinction that matters: a **workflow-level** skip (a `paths:` filter that
stops the run from existing) produces **no check run at all**, so the context
stays "Expected" forever and the PR is genuinely BLOCKED — that is what
`.github/workflows/test262-pr-stub.yml` exists to prevent. A **job-level** `if:`
skip inside a run that did start is satisfied, not missing.

**2. A non-green NON-required check is not harmless.** It drives
`mergeStateStatus` to `UNSTABLE`, and `scripts/enqueue-green-prs.mjs` enqueues
only `{CLEAN, HAS_HOOKS}` — `UNSTABLE` is deliberately excluded. A PR can
therefore have every required check green and never be enqueued, indefinitely,
with nothing naming the cause (#3878, #3904, #3919/#3934). Re-run the failed job
(`gh run rerun <run-id> -R loopdive/js2wasm --failed`) to get back to `CLEAN`.

**3. `auto-refresh-prs` SKIPS DRAFTS.** `.github/workflows/auto-refresh-prs.yml`
filters to `BEHIND`, non-draft, non-`hold` PRs, so a **draft PR is never
rebased** and silently rots against a moving `main` — PR #3919 was 177 commits
behind. Marking a PR draft is not a pause button; it opts the PR out of branch
maintenance. Take a PR out of draft before expecting any automation to touch it.

### Watching a PR's checks: `pending == 0` is NOT "settled" (#3965)

An empty pending list means "nothing pending **that exists**", which is
indistinguishable from "nothing pending". Right after a push GitHub has created
only a couple of check runs, so a watcher that polls `statusCheckRollup` and
stops when no check is `IN_PROGRESS` will settle **immediately**, on a rollup
that contains none of the required jobs, and report green. Observed for real
while watching PR #3950: the first poll returned four checks (`retarget`,
`cla-check`, `release-pending`) with zero pending, and the watcher declared CI
settled roughly a minute after the push.

Two floors make a watcher honest — apply **both**:

1. **Floor the check count.** Require every required check to be **present by
   name** (the list above) before interpreting pass/fail at all. Absence of a
   job is not a pass. Note this is a **presence** test, not a `SUCCESS` count —
   per fact 1 above, a `skipped` conclusion satisfies the requirement, so
   counting `SUCCESS` would reject a legitimately-ready PR.
2. **Pin the head sha.** The API lags a push, so the rollup can still describe
   the **previous** head, whose checks may be complete and passing. Compare
   `.headRefOid` against the sha you actually pushed and refuse to settle until
   they match; settling on a stale head reports a green that says nothing about
   the code under review.

Related: a dropped `synchronize` webhook can leave the PR head behind the fork
ref indefinitely (20 minutes observed on #3950, both shas read full-length, so
not the truncated-sha trap of the `head_sha=` query). The remedy is a **new
commit** — `main` and published branches are append-only, so never force-push to
"resync".

---

## 2. Reviewer policy

- **At least one approving review from a CODEOWNER** is required before a PR
  can merge. The CODEOWNERS file at the repo root maps paths to required
  reviewers.
- **Stale reviews are dismissed** when new commits are pushed to the PR
  branch. This prevents an approval given against an earlier diff from
  silently authorising later changes.
- **The PR author cannot approve their own PR**, including admins.
- **Code-owner review is required for every protected path** — the CODEOWNERS
  entry is treated as authoritative, not advisory.

### `[skip-review]` label exception class

Two narrow classes of commit may bypass the human-review requirement when
labelled `[skip-review]`. The label is enforced at the policy level (in
this doc), not at the GitHub API level, so reviewers should still spot-check
labelled PRs for misuse.

Permitted bypass scopes:

1. **`ci-status` bot commits** — _retired._ The SHA-correlation feed under
   `.claude/ci-status/` and its `ci-status-*.yml` writer workflows were
   deleted in #6796 (the writers had been `workflow_dispatch`-only stubs
   since 2026-07); no such commits occur any more.
2. **Planning artifact regen** — paths under `dashboard/data*`,
   `dashboard/data.js`, `public/graph-data.json`, and `plan/goals/`,
   `plan/issues/sprints/**` when the only diff is the output of
   `pnpm run build:planning-artifacts`. Cf. `ci.yml`'s
   `Commit regenerated planning artifacts` step.

Bypass MUST NOT be used for `src/**`, `tests/**`, `scripts/**`,
`.github/workflows/**`, `docs/**`, `CLAUDE.md`, `CODEOWNERS`, or
`package.json`. If a `[skip-review]` PR touches any of those paths the
reviewer should require a normal CODEOWNER approval before merging.

---

## 3. Test262 gate decision (sharded + merge-queue model)

On a pull request test262 never runs (#2519, #7551): the two required
contexts are green no-ops, and since #7558 the same holds for every check but
`cla-check` and the cheap gate (§1, "Where each check runs").

The test262 workflows:

- **`test262-sharded.yml` is the authoritative gate, in the merge queue.** The required
  check is `merge shard reports`. Since #7551 it carries the IR-path
  current-edition gate in the merge queue, and the legacy matrix runs daily
  (see "The merge-queue test262 gate" below). The queue-model notes that
  follow describe the legacy matrix as it ran in the queue until then.
  - Queue model (#109 → #1956, see `plan/method/pr-drift-protocol.md`):
    every PR is validated on its own `merge_group` ref. Historically this
    was pinned to a `batch=1` serial queue because the regression gate diffed
    each group against the **main baseline**, where the cumulative diff of a
    multi-entry queue window lets one PR's improvement mask another's
    regression (ALLGREEN hiding). #1956 retires that constraint: each
    merge_group run publishes its merged JSONLs keyed by the group head SHA,
    and the next group's regression-gate diffs against its **exact
    predecessor group** (the group head's first parent), isolating each PR's
    own delta. Fallback order when a predecessor artifact is unavailable:
    #1081 runs/<merge-base> cache, then latest-main baseline — i.e. exactly
    the pre-#1956 behavior.
  - **Queue configuration — MEASURED LIVE 2026-09-03, not restated from
    intent.** Read straight off the ruleset REST endpoint (see below), the
    effective values on `main` are:

    ```json
    { "merge_method": "MERGE",
      "max_entries_to_build": 1,
      "min_entries_to_merge": 2,
      "max_entries_to_merge": 5,
      "min_entries_to_merge_wait_minutes": 5,
      "grouping_strategy": "HEADGREEN",
      "check_response_timeout_minutes": 120 }
    ```

    **`min_entries_to_merge` is 2, not the 1 this paragraph and the floor note
    below both claim.** #3914 Step 2 raised it to 2 on 2026-08-14 and the
    revert recorded on 2026-08-15 **never reached the ruleset** — see the floor
    note for why that is not free. `max_entries_to_build: 1` (no speculation)
    and `max_entries_to_merge: 5` are confirmed correct. Intent for the floor
    is unresolved: either revert it to 1 as #3914 concluded, or record 2 as
    deliberate; it is currently neither.

    **Read live again 2026-12-24: `max_entries_to_build` is 4, everything else
    as above.** `scripts/queue-test262-batch.mjs` lets the entries the queue
    builds together share one test262 run (rules: `scripts/lib/queue-share.mjs`,
    #8975): the last entry measures, the others defer to it, and they land
    together. An entry behind a run that is already measuring waits for it and
    shares the next one (#8956); if its own change cannot move test262, it then
    measures nothing. An entry behind a failed one waits too, because the queue
    will rebuild it, and one that conflicts does not part its neighbours (#9068).
    A depth of 4 therefore costs one full run, not four. At most `max_entries_to_merge`
    entries share a run, so raise it together with `max_entries_to_build` (#9308).
    The plan job `select IR standalone measurement scope` can run for
    up to 20 minutes. The passages below that call the depth 1 describe
    the queue before that change.

    These live in the repo ruleset, not in any workflow file. **Read them with
    the REST endpoint, which needs no repo-admin `gh`:**

    ```bash
    curl -sS -H "Authorization: Bearer $GITHUB_TOKEN" \
      https://api.github.com/repos/loopdive/js2/rules/branches/main \
      | jq '.[] | select(.type=="merge_queue") | .parameters'
    ```

    `scripts/set-merge-queue-config.sh` (`--show` / `--check` / apply) is still
    the way to *write* them and needs repo-admin `gh`. Before that script existed
    the values were invisible from the repo and this doc's record of them went
    six weeks stale — it still said `max_entries_to_build: 5` long after the
    2026-06-20 wedge reverted it. Treat the script's `--show` output as
    authoritative and this paragraph as the intent.
  - **The two knobs are not the same thing — and NEITHER of them batches CI
    runs.** (Corrected 2026-08-15; the previous version of this bullet claimed
    the cap gives "one run for N PRs", which is not what GitHub's product does.)
    - `max_entries_to_merge` / `min_entries_to_merge` (**merge limits**) only
      group the final fast-forward to `main` of queue entries that have EACH
      already passed **their own** `merge_group` run. GitHub's docs describe
      them as "the number of pull requests to merge into the base branch at the
      same time", and merge limits explicitly do **not** combine `merge_group`
      builds (GitHub community discussion #58523). Every queued PR always gets
      its own temporary branch and its own full shard-matrix run — the native
      merge queue has **no fewer-runs-than-PRs mode**. The fixed per-run
      overhead can never be amortised across PRs with these knobs.
    - `max_entries_to_build` (**speculation depth, 1**) builds up to N
      _separate_ groups concurrently, each with its own full run. It is capped
      at a ~1.25× theoretical win, it puts 5 × ~102 shard jobs on a
      ~120-runner pool, and it is the **only** setting under which a queue
      change ejects other PRs' in-flight runs (any membership change
      invalidates every descendant speculative group). It was enabled by #1956,
      reverted during the 2026-06-20 wedge (#2519 / #2522), and the shard
      matrix has since been resized _for_ a serial queue —
      `scripts/gen-test262-mg-matrix.mjs` assigns 102 of the 120 runners to a
      single merge group. **Do not re-enable it**;
      `set-merge-queue-config.sh` refuses a value > 1 without
      `--allow-speculative-build`. The arithmetic and the four historical
      failure modes are in
      `plan/issues/3914-ci-throughput-merge-queue-batching.md`.
  - **Adding a PR to the queue tail never ejects or cancels anything.** A merge
    group's membership is fixed when the group is created; a later arrival
    forms the *next* group. The one operation that _does_ cancel a run is
    re-adding a PR that is already **in** the in-flight group, which is why
    `scripts/enqueue-green-prs.mjs` is trailing-add-only (#2560,
    `isTrailingAddCandidate`) and why agents never enqueue (#2786). Raising the
    batch cap does not change this — see `project_merge_queue_requeue_cancels_run`.
  - **A red batch ejects every PR in it — that is priced in, and handled.**
    GitHub removes the whole failed group from the queue and does not bisect.
    #3914 landed the three sites that previously assumed one PR per group:
    the predecessor-baseline lookup uses `merge_group.base_sha` (P1),
    `auto-park` parks **every** member and names the co-members (P2), and the
    #2975 park-race guard maps the failure onto every member (P3). Recovery is
    optimistic-batch/split-on-failure: re-enqueue the members singly to
    attribute. Cost is one wasted run, which is the `e`-weighted term in
    #3914's sizing.
  - **A red test262 run that several entries share names the PR** (#8967): the
    lost tests alone are repeated on each entry's commit
    (`scripts/test262-blame-queue-entry.mjs`), `auto-park` holds the PR that lost
    them, and the other entries go back through the queue.
  - **An entry whose `CI` run is red leaves the queue at once if the `CI` run of
    the entry it is built on is green** (#9112). Before, `auto-park` waited
    until that entry had landed, and every entry behind the red one was red too.
  - **`min_entries_to_merge` was measured a NO-OP by #3914 Step 2 — but the
    revert never landed, and it is LIVE AT 2 as of 2026-09-03.** The analysis
    below stands; only its status line was wrong. Read together with the
    measured block above: because `max_entries_to_build: 1` guarantees a second
    entry is never green simultaneously, the floor is satisfied only by the
    5-minute timer expiring, so **every fast merge pays that timer** — which is
    the "added latency on quiet-queue fast merges" this note predicts, now in
    force rather than reverted. Docs-only PRs go green in ~2-3 min and this
    repo merges many of them. The floor was raised to 2 (5-min timer) on
    2026-08-14T18:16Z on the "the floor is what forms groups" hypothesis.
    Measured across all of 2026-08-15 up to 13:34Z: **29/29 successful merge
    groups still carried exactly one PR**, one full run each, merging ~15 min
    apart — including a window where entries for #4557/#4558/#4559 were
    stacked in the queue simultaneously (their queue merge commits are all
    dated 12:39–12:44Z) and still consumed three full runs. The floor cannot
    bind on this queue, for two structural reasons:
    1. the wait timer counts from queue entry and, per GitHub's docs, the
       queue then "stop[s] waiting for more entries and merge[s] with fewer
       than the minimum" — under load the head's queue wait (≥ one ~15-min
       run) always exceeds the timer, so the floor is waived at every merge
       decision;
    2. merging ≥2 entries together requires ≥2 entries green simultaneously,
       which `max_entries_to_build: 1` makes impossible — the next entry's
       run is only dispatched **after** the head merges (observed +2 s).
    Its only observable effect is added latency on quiet-queue fast merges
    (docs-only runs go green in ~2-3 min, inside the timer). Conclusion for
    future readers: **no ruleset setting batches N PRs into one CI run** —
    that mode does not exist in GitHub's native merge queue. Genuine per-run
    amortisation requires a queue product that builds batches (e.g.
    Mergify-style) or a bot-maintained train PR — a project-lead decision,
    not a ruleset flip.
  - **Intra-group masking is narrower than this doc used to claim.** It applies
    only to the test262 _delta_ gate, not to `quality` / `cheap gate` /
    `equivalence-*` (pass/fail), nor to the catastrophic guard (#1668) or the
    standalone floor (#1897/#2097), which are **absolute** thresholds. And even
    for the delta gate the merged JSONL is per-test, so a batch that regresses
    three tests still names those three ids. Batching costs **attribution**
    (which member did it), not detection.
  - Path filter restricts the matrix to PRs that touch source / test /
    config files. Docs-only PRs skip the full matrix.
  - The `cheap gate (main-ancestor + lint)` job in the same workflow is
    also required — it's a fast reject path before the matrix runs.
  - The `promote-baseline` job (push: main only) is the canonical
    writer for `benchmarks/results/test262-current.json` (landing-page
    summary) and the `js2wasm-baselines` repo's `test262-current.jsonl`
    (history feed for the trend chart). The `refresh-committed-baseline.yml`
    workflow consumes the sharded artifact to sync the committed JSONL.
  - **Baseline pushes to `main` MUST authenticate with the `MAIN_DEPLOY_KEY`
    SSH deploy key, never `GITHUB_TOKEN`.** The deploy key is the only auth
    path in this ruleset's `bypass_actors` (DeployKey: `always`); a
    `GITHUB_TOKEN`-authenticated push to `main` is rejected by ruleset GH013
    ("Changes must be made through a pull request") and silently FREEZES the
    committed baseline while the `js2wasm-baselines` repo moves on — the
    drift deadlock (regression gates go blind; phantom ~500-test regression
    in `git status` / fresh clones). All three baseline-promoting jobs use
    the deploy key + the `baseline-promote` Environment (deployment branch
    restricted to `main`): `promote-baseline` (test262-sharded.yml), the
    scheduled `sync` (baseline-summary-sync.yml), and the manual emergency
    `merge-and-promote` (refresh-baseline.yml). PR #725/#896 and #3 each
    regressed one of these back onto `GITHUB_TOKEN`; do NOT swap any of them
    back. If GH013 recurs, first confirm the ruleset still lists the
    `DeployKey: always` bypass actor
    (`gh api /repos/loopdive/js2wasm/rulesets/16700772 --jq .bypass_actors`).
  - **`refresh-baseline.yml` is enabled again and dispatch-only.** It was
    `state=disabled_manually` on 2026-07-25 and 2026-08-01, when a dispatch
    returned HTTP 422. It has been running since: dispatch runs were observed
    on 2026-11-26. #7551 removed its 8-hourly cron, and nothing dispatches it
    automatically. Its EMERGENCY mode is an unconditional, guard-ignoring
    promote: use it by hand only.
    **Note `gh workflow list` simply OMITS disabled workflows**, so absence
    there is not evidence of non-existence — query the API by id or path.
  - **Before relying on ANY documented lever, check it is enabled**, not just
    that it exists:
    `gh api repos/loopdive/js2wasm/actions/workflows --jq '.workflows[]|"\(.state) \(.path)"' | grep -v '^active'`.
    Disabling a workflow silently invalidates every runbook line naming it and
    nothing links the two, so an untested recovery path is indistinguishable
    from a working one until the moment it is needed. When disabling a
    workflow, grep the docs for its name **in the same change**.
  - The `check for test262 regressions` job is also required. Since the
    JS-host lane retired (#8057) it is a green no-op that only publishes its
    context; it used to diff the merged js-host report on the **net** rule.
- **`test262-pr-stub.yml` is the path-excluded companion producer (#4).**
  The `paths:` filter above means a PR that touches **no** test262-relevant
  path (docs-only, plan/bookkeeping, or a `tests/issue-N.test.ts`-only PR —
  those test files are not in the allowlist) never triggers
  `test262-sharded.yml` at all, so its three required contexts
  (`cheap gate (main-ancestor + lint)`, `merge shard reports`,
  `check for test262 regressions`) are never produced and the PR is
  permanently BLOCKED ("3 of 6 required status checks expected") even when
  fully green. `test262-pr-stub.yml` runs on **every** PR, diffs base..head
  through `scripts/test262-paths-match.sh` (the same single source of truth
  the `&test262-paths` allowlist mirrors), and emits those three contexts
  **green only when no test262-relevant path changed**. When a test262 path
  did change, the three stub jobs `skipped` (a skipped job publishes no
  context), so the real workflow remains the **sole** producer — the two are
  mutually exclusive on the same matcher, so the green stub can never mask a
  red real run (the PR #496 masking trap). Correctness: a path-excluded PR
  cannot affect conformance, and the merge **queue** still runs the full
  authoritative validation on the merge_group ref regardless (#1657), so
  nothing lands without the real gate's verdict on the merged-with-main tree.

- **Per-lane gating inside a merge_group run.** The two test262 lanes —
  js-host (`gc`, 66 shards) and standalone (36 shards) — have separate
  baselines, separate regression gates and separate shard-weight maps, so
  `scripts/test262-paths-match.sh` also answers the question per lane
  (`--target host|standalone`). The `changes` job publishes `run_host` /
  `run_standalone` alongside `run_shards` (which stays exactly their OR, so
  every existing consumer is unaffected), and a lane the queued diff provably
  cannot move is dropped from the merge_group shard matrix entirely.
  Constraints that make this safe, all pinned by
  `tests/test262-per-lane-gating.test.ts`:
  - A path is narrowed to one lane **only** when the runner demonstrably does
    not read it on the other. Today that is exactly the two shard-weight maps
    (`tests/test262-slow-tests.json` / `-standalone.json`). **All of `src/**`
    stays both-lane** — `target: "standalone"` is a flag through the same
    compiler, not a separate source tree, so there is no sound src-level split.
  - Every uncertain path (missing `base_sha`, failed or empty diff, unexpected
    matcher output, any non-`merge_group` event) emits **both** lanes, and
    consumers read the outputs as `!= 'false'` so a missing output means "run".
  - The surviving lane keeps its **full** shard count, so its corpus partition
    is byte-identical to a two-lane run and stays comparable to the baseline.
  - `push` / `workflow_dispatch` always run both lanes: `promote-baseline`
    publishes both baselines from those runs. A single-lane merge_group also
    does **not** publish the `test262-group-<sha>` artifact, so the #3448
    push:main probe MISSES and the full two-lane matrix runs before promoting.

For one-off sharded runs outside the normal PR/merge_group path,
`workflow_dispatch` is the supported entry point.

**A bare dispatch PROMOTES. Pass `skip_promote: true` for any measurement.**
`promote-baseline`'s `if:` admits `push || workflow_dispatch`, and its
"Push baseline artifacts to js2wasm-baselines repo" step carries no guard of
its own. So a dispatch on *any* ref overwrites `loopdive/js2wasm-baselines` —
the regression-gate baseline every open PR is diffed against — with that ref's
numbers, re-stamps the #2097 high-water mark, and can push a `[skip ci]` commit
to `main` (the rebuild tax below) plus redeploy Pages.

The trap is that it is inverted: promote runs only when `merge-report`
**succeeds**, so the *clean* measurement — the one that finds nothing wrong —
is exactly the one that overwrites. It never self-blocks.

`skip_promote` is the only promote suppressor that leaves the measurement
comparable to the published baseline; the other three each change what is being
measured, so none of them can substitute for it:

| input | suppresses promote | report comparable to the published QuickJS baseline |
| ------------------------- | ------------------ | --------------------------------------------------- |
| `ir_first` | yes | no — IR-first compile path |
| `layout_emit` | yes | no — per-type layout emission |
| `eval_engine: interpreter` | yes | no — different standalone eval lane |
| `skip_promote` | yes | **yes** — identical compile, run and engine |

Use it for bisects and for every manual rerun on a non-tip ref; the merged
report artifact is the output. Gating that one job is sufficient — both write
paths (the baselines-repo SSH push and the deploy-key push to `main`) live
wholly inside `promote-baseline`, the only side-effecting job (the retired
`write-run-cache-bot` host cache writer was deleted, #8057).

### The merge-queue test262 gate: IR path × current edition (#7551)

Owner decision, 2026-11-26.

**Per event, what runs:**

| Event | test262 work | `merge shard reports` (required) |
|---|---|---|
| `pull_request` | none | green no-op |
| `merge_group` | IR path (`TEST262_COMPILER_PATH=ir`, standalone), every edition through `gatedThrough` (`scripts/test262-current-edition.json`: ES5 and ES2015, 80 shards, #8864, #9012) | **gate**: fails when a test of those editions went pass → not-pass against the IR measurement of the group's `base_sha` |
| `push` to main | the IR edition measurement only when the queue did not measure this SHA; and (#7537) the legacy lane's **completed editions** (ES5, 16 shards, 8 at a time, providers built), never promoted. One lane at a time: a waiting merge is replaced by a newer one (#8833) | the completed-edition check: per test against the previous push's `test262-legacy-completed-measurement`, re-checked once; a confirmed failure turns main red and labels the merged PR(s) (phase 1: label and alarm only, see below) |
| `schedule` (**daily**, 21:17 UTC) / dispatch | full legacy matrix (102 shards) with the high-water floor, edition ratchet and #1897 guard, then `promote-baseline`; full-corpus IR measurement. Both matrices run at `max-parallel: 20`, so about 80 of the ~120 runners stay free for the merge queue (#8913) | the legacy gates; a breach fails the scheduled run, blocks promotion, and names the commits since the last green full run (daily or `full_run` dispatch). `-f full_run=true` runs this same job set by hand |
| dispatch with `compiler_path_measurement`, every two hours from `test262-ir-site-refresh.yml` (#9060) | the full corpus on the IR path for WasmGC, at `max-parallel: 100`. With `linear_memory` (#9668) also for linear memory: each program is prepared once and lowered twice, in 256 shards. The refresh sets it when `src/backend/linear` changed since the last measurement of linear memory, and otherwise once a day, with the first measurement after midnight UTC (#9811, project-lead decision, 2026-12-26). The site keeps showing the last linear figures with their commit. Two artifacts, `test262-ir-standalone-measurement` and `test262-ir-linear-measurement`, which the site publishes: its last job starts the refresh again, because GitHub starts no `workflow_run` for the end of a run that `GITHUB_TOKEN` dispatched (#9881). The compile time of both is in the rows of WasmGC (`compile_ms`), so do not compare it with that of other runs | none |

**Edition measurement details:**

- Edition runs upload `test262-ir-standalone-edition-measurement`. The job
  summary of `merge complete IR standalone measurement` lists pass, fail and
  compile_error counts, regressions and improvements.
- The baseline is the measurement of `base_sha` (the predecessor group or
  the main tip). Failing that, it is the nearest first-parent ancestor with
  one, at most 25 commits back.
- With no comparable baseline, the summary says **"No baseline — not
  compared"** and the gate passes. That happens on the first run, after an
  edition switch, or after an eval-engine change.
- Every pass → not-pass is gated, **except a first pass → `compile_timeout`**
  (#7537, owner 2026-11-27), which is listed and goes on the measurement's
  `timeoutWatch` (`timeout-watch.json` in the artifact: file, first commit,
  PR set).
  - In the next measurement a watched row counts as a baseline pass. If it
    times out again it is re-checked once on a single worker with a 60 s
    compile timeout; if that still times out, or the row now fails, it is a
    **confirmed repeat**.
  - A confirmed repeat never parks the group. It labels and comments on
    the PRs where the timeout first appeared (`post-merge-regression`, or
    `-unattributed` for several), names the current group as a second
    suspect, and leaves the watch list.
  - A row that never passed is never gated.
- Every other regression is re-checked once the same way (single worker,
  the shard's env) before it gates; a row that passes was a shard-run flake
  and is reported as one. At most 50 candidates are re-checked
  (`RECHECK_MAX_ROWS`); above that the verdict stands as measured, so a real
  break never holds the queue head for a serial re-check of hundreds of rows. `scripts/test262-edition-verdict.sh` runs
  report → re-check → report for both the queue gate and the push lane.
- Edition baselines rank ahead of full ones in the window: only an edition
  baseline remembers a passing test that has dropped out of today's edition
  list (a narrowed classifier or category list), and such a test fails as
  `missing`.
- **Deliberately moving a test out of the edition:** list it, with a
  reason, in `scripts/test262-edition-reclassified.json` in the same PR.
  Listed tests are reported, not gated. Once that PR's edition
  measurement is on main, later runs no longer see the test, and the
  entry can be removed.
- A baseline-passing test with no row in the run is a regression when the
  test262 revision is unchanged (`missing`), and is listed as not
  comparable when the revision changed. Edition runs are also validated
  against the exact edition file list (`--expected-paths-file`).
- A crashed report (any exit other than 0 or 3) fails the step "Edition
  report did not complete (#7551) [infra]"; auto-park reads `[infra]` as
  no verdict and does not park.
- Auto-park copies the regressed-test annotation into its park comment. A
  failed baseline download is classified as infra, so the queue retries it
  instead of parking.

**The protected lane after the merge (#8864).** A test that was ever green
stays green. The queue gates that through ES2015; `test262-protected.yml`
measures the ever-green tests of everything else (later editions, proposals,
unclassified files) on main, on the same IR path:

- The ever-green list holds every
  file that passed in any full IR measurement of main or in this lane
  (`scripts/test262-evergreen.ts`). It travels in the lane's artifact
  `test262-ir-standalone-protected-measurement` (90 days) and never shrinks;
  without that artifact it is rebuilt from the retained full measurements.
- One run at a time, the newest merge next, 48 shards, 8 at once (#8971). A loss is
  re-checked alone on one worker, then turns the run red and is labelled and
  alarmed by the same rules as the completed-edition check below. It blocks no
  merge. The summary also lists every older loss ("Passed once, do not pass now").

**The completed-edition check on push (#7537), phase 1: label and alarm only.**

- Every legacy run uploads `test262-legacy-completed-measurement` (results,
  `scope.json`, `timeout-watch.json`, the edition report), green runs
  included, for 30 days.
- With no earlier measurement (the first run, an expired artifact, an
  eval-engine switch), and for any row the earlier one lacks, the completed
  rule is the baseline: every row passes but the ratchet's reviewed
  exceptions. A failure is still compared, re-checked and fails the run,
  but it may predate every PR in range, so no PR is labelled: one "no
  earlier measurement: N completed-edition rows fail; not attributed" notice
  goes to #8775 instead.
- The alarm job treats the report as untrusted (on a merge group, the group's
  own scripts wrote it). It acts only on test paths and statuses of the known
  shape, on PR numbers that appear in a first-parent merge subject of main
  (the last 200 commits) or of the merge group's own history, and on a
  repeat's origin as the baseline run's own `timeout-watch.json` records it,
  after checking that run is this workflow's and measured a commit of main.
  Anything else is dropped with a warning.
- The predecessor is the nearest first-parent ancestor with one. While a
  nearer push run is still in flight the check waits, at most 45 min,
  holding its runner. After that it uses the nearest measured commit, which
  widens the PR range.
- The lane runs one push at a time (`test262-legacy-shards.yml`, #8833). A run
  that a newer merge replaced while it waited measures nothing and is green;
  the newer run covers its PRs.
- The PR set is the first-parent merge commits in that range:
  - one PR gets `post-merge-regression`;
  - several all get `post-merge-regression-unattributed` (no bisect in
    phase 1).
  - Each gets one marker-guarded comment with the rows, the run and the 24 h
    deadline, and #8775 gets one comment per incident
    (`scripts/test262-post-merge-alarm.mjs`). The `post-merge test262 alarm
    (#7537)` job posts them. It is the only job with write scopes, and it runs
    no measured code: on a merge group it checks out the base, installs
    nothing, and never fails the run.
  - A later push that finds only the same rows labels nothing.
- **Revert:** the author has 24 h from the label for a fix-forward PR. After
  that, if the latest push run on main still fails the rows, the lead opens
  a plain revert PR. Nothing reverts automatically. After the first week the
  owner decides on automation from the incident record in
  `plan/issues/7537-ci-test262-current-edition-scope.md`.

**What this trades away:**

- A legacy-lane regression outside the completed editions, is
  detected after the fact (within a day), not blocked. One in a completed
  edition, or a lost protected test on the IR path, is detected after the push
  that merged it, also not blocked.
- The landing page, `test262-current.json` and the js2wasm-baselines floor
  are as of the last green daily run. The daily run cancels itself when nothing that can change a result
  landed since then (`scripts/test262-unchanged-since.mjs`, #9060); docs, issue files and the website do not count.
- **Before a release, the full run is dispatched by hand and must be green:**
  `gh workflow run test262-sharded.yml --ref main -f full_run=true`, then check that `merge shard reports`,
  `promote merged report to main baseline` and `merge complete IR standalone
  measurement` passed. `full_run` selects exactly the daily job set. Plain
  `gh workflow run test262-sharded.yml` runs the legacy half only;
  `-f compiler_path_measurement=true` runs the IR half only, and combining
  it with `full_run` is refused.
- Known limit: an infrastructure failure in the queue gate (a baseline
  download that fails after its retries, or a crashed report) makes the
  queue retry the PR with no cap. There is no retry counter; a persistent
  infrastructure failure shows up as a PR cycling in the queue.
- `refresh-baseline.yml` is dispatch-only. Its 8-hourly cron promoted
  without gates.
- `baseline-floor-staleness-alert.yml` breaches on floor **age** above
  48 h. The derivation:
  - 24 h of daily cadence;
  - 10.3 h, the worst measured start delay: the former daily 02:23 UTC cron
    started 6.2–10.3 h late over 30 runs (2026-10-28..11-26). The delay at
    the new 21:17 slot is not yet measured;
  - about 4 h of run time before promotion.

  A healthy floor therefore reaches about 38 h. 48 h leaves about 10 h of
  slack and breaches before a second missed promotion (about 72 h). A red
  alert means no green full run promoted for two days: the landing-page
  numbers and the legacy baseline are that old, and the lead dispatches
  `full_run=true` after fixing what failed. The alert **only alerts**: the
  run fails and names the age and the last green full run. Its auto-heal, a forced `refresh-baseline.yml` dispatch,
  was removed (owner decision 2026-11-26), because after a failed run it
  would bank the regression. A forced refresh is a manual dispatch only.

**IR numbers on the site (#7616).** Full-corpus IR runs (daily, dispatch)
upload `test262-ir-standalone-measurement`; edition runs upload
`test262-ir-standalone-edition-measurement`. `deploy-pages.yml` runs
`scripts/test262-ir-site-measurements.mjs`, which publishes:

- every IR file and every edition row from the newest full run, with that
  run's commit and date, so nothing the pages sum or scale mixes commits;
- beside those rows (`currentEdition` in `ir/test262-standalone-editions.json`),
  the current edition's figure from the newest edition run whose commit is
  LATER on main's first-parent line than the full run's, with its own commit
  and date. The IR provenance line on both pages shows it after the full
  run's. A queue group that failed or was cancelled never lands on main, so
  its measurement is never shown. An edition run is never presented as a
  full-corpus score;
- in the edition history, the newest measurement of each day of each kind;
  an edition-only point is drawn only at its own edition's scope.

The deploy after a merge (`push` to main) picks up the measurement of the
group that just landed, once that group's `Test262 Sharded` run has
completed. With no retained valid edition artifact the site shows the full
run alone.

**Rollback (the gate only; the alert-only staleness rule stays):** a plain
`git revert` of the Part B commits does not apply cleanly (5d7abeaf87 and
the auto-heal removal 3c90c135e2 touch the same files). Instead, restore
the gate's files from the last Part A commit, `27a77da585`, in one PR:

```bash
git checkout 27a77da585 -- \
  .github/workflows/test262-sharded.yml .github/workflows/refresh-baseline.yml \
  .github/workflows/retry-test262-baseline.yml scripts/test262-ir-pages-artifacts.test.mjs \
  tests/issue-1897.test.ts tests/issue-3611-promote-baseline-runs-on-hit-path.test.ts \
  tests/issue-4153-test262-sharded-pr-gating.test.ts tests/issue-4350-baseline-refresh-cron.test.ts \
  tests/test262-baseline-auto-retry.test.ts tests/test262-per-lane-gating.test.ts
git rm tests/issue-7551-job-skip-propagation.test.ts  # models the #7551 job graph only
```

That brings back the 102-shard legacy merge_group gate, promotion on push,
the daily full IR run and the 8-hourly refresh. It leaves alone the alert-only, age-based
staleness check (`baseline-floor-staleness-alert.yml`,
`check-baseline-floor-staleness.mjs`), the auto-park changes and the
scope script. Then edit the Cadence text in `docs/agent-handbook.md` ("Test262") and this section by
hand. Required-check names and baseline files are unchanged.

### Pushing to `main` from a workflow — the rebuild tax (#3915)

Two facts about the merge queue that are non-obvious, and each of which sent
triage down a wrong path before being written down.

**1. `[skip ci]` does NOT make a push inert to the merge queue.** It suppresses
_workflows on that commit_. It does **not** stop GitHub rebuilding every queued
merge group on the new base, and a rebuild **discards the `merge_group`
validation already running** — including one that has already gone fully green.
The marker reads as "this push is harmless", and that reading is wrong. There
is no failure, no park and no label when this happens: a green run simply
vanishes and a new one starts. What a human reports is "the queue is stuck."

**2. The SHA in `gh-readonly-queue/main/pr-<N>-<sha>` is the BASE commit, not
the group head.** Two distinct groups for the same PR therefore look like one
run set unless you compare the embedded SHA. Grouping `merge_group` runs by
`head_branch` alone produces an "all green" report on a group that was
superseded. To attribute a rebuild, look up the commit the _superseding_ group
was based on — do not match against a hardcoded list of known bot SHAs.

Because a `push: main`-triggered bot lands its commit _after_ the merge that
triggered it, the tax **scales with merge throughput**: the busier the queue,
the more validation is thrown away. Measured 2026-07-31 17:55–23:11Z over 20
distinct PRs, 6 needed more than one merge group and **5 of those 6 rebuilds
were rooted at the one un-gated bot pusher**; the sixth was a legitimate PR
landing ahead, the only kind a serial queue must pay for.

**So: every workflow that pushes to `main` must gate that push on the merge
queue.** Use the shared `scripts/main-push-queue-gate.mjs`
(`test262-sharded.yml` and `baseline-summary-sync.yml` carry an equivalent
inline gate from #1951). Its rule is:

> **defer** ⟸ the queue is _positively_ busy **and** the artifact is
> _positively_ fresh. Everything else proceeds.

With `--wait-minutes` (#9610, used by `benchmark-refresh.yml`) a push past the
staleness floor waits until the oldest merge group is at most two minutes old, which
is right after a round has landed. On 2026-12-25 at 22:49Z a push in the middle of a
round threw away 15 minutes of checks of eight PRs. When no such moment comes, the
push is left to the next run (#9804), unless the artifact is older than twice the floor.

Two design points that are easy to get wrong:

- **Fail-open is correct here, and it is not a violation of "a detector must be
  able to say I don't know".** That rule exists because a _verifier_ which
  cannot see must not fall onto the reassuring side. This is a _deferral_, and
  the cost asymmetry is reversed: unknown ⇒ push costs at most one discarded
  validation, once, whereas unknown ⇒ defer can freeze the artifact
  indefinitely on a flaky API — silently, because a skipped push looks exactly
  like a no-op one. The gate still _reports_ that it could not see, via a
  `::warning::` and an explicit `queue=UNKNOWN` in the verdict line.
- **A gate that did not RUN is not an unknown reading — callers fail CLOSED
  (#6799).** The script handles its own unknowns and exits `0` (proceed) or
  `10` (defer). Any other exit is a crash or a missing script, and the calling
  step fails with an `::error::` and writes `decision=error`; the push step runs
  only on `decision == 'proceed'`. Until #6799 the callers wrote `proceed` on
  any non-zero exit, so a broken gate pushed as if it had approved.
- **Read freshness from the artifact, never from `git log`.** Every promote job
  here is `fetch-depth: 1`, where `git log -1 --format=%ct -- <path>` returns
  **empty rather than erroring**. Empty parses as "unknown age", which fails
  open — silently disabling the staleness floor forever while the gate keeps
  reporting success. Pass a timestamp carried _inside_ the artifact
  (`benchmark-manifest.json` → `generatedAt`).

**Better still: do not push to `main` at all — promote through a PR.** The gate
above is damage control, and it is damage control with two deliberate holes: the
staleness floor _overrides_ the queue check once the artifact is old enough, and
an unreadable queue fails open. Both are the right call for a direct push, and
both mean that on a busy day the deferrals accumulate until something forces a
push into a live merge group anyway. Routing the artifact through a PR removes
the class instead of bounding it: `main` then only ever advances via the queue,
which is this document's own rule for everything else.

`npm-compat-refresh.yml` is the reference implementation (2026-08-09). The shape
that makes it cheap and non-blocking:

- **One reused branch, force-updated, with at most one open PR on it.** Artifact
  PRs coalesce; a backlog of stale ones would be worse than the problem.
- **The diff must stay artifact-only.** `benchmarks/results/**` and
  `website/public/**` are absent from the `&test262-paths` anchor in
  `test262-sharded.yml`, so the merge_group `detect` job emits
  `run_shards=false` and the ~19-minute shard matrix is skipped. One file on
  that anchor — `package.json` is the easy mistake — puts the whole matrix back.
- **No `[skip ci]`.** The PR needs its checks to run to reach `CLEAN`, and the
  landing commit needs to be visible to `deploy-pages`.
- **The PR must be opened by an actor that is not `GITHUB_TOKEN`** (mint a
  GitHub App token). A `GITHUB_TOKEN`-created PR fires no `pull_request`
  events, so it never gets CI or `cla-check`, never
  reaches `CLEAN`, and `auto-enqueue` never touches it — a PR that strands
  forever while looking healthy.
- **Do not enqueue from the workflow** (#2786). `auto-enqueue.yml` is the single
  enqueuer.
- **Do not force-update the branch while its PR is in the merge queue** — that
  rebuilds the in-flight group and cancels its run, which is the same harm
  relocated. If the queue cannot be read, push anyway: an unreadable gate must
  never freeze the artifact.

`benchmark-refresh.yml` and `refresh-baseline.yml` still push directly and still
use the gate; the script stays for them.

A **staleness floor** (`--stale-after-hours`, 6h) keeps a never-draining queue
from freezing the artifact: past the floor the push proceeds anyway, trading at
most one rebuild per floor-period against an unbounded freeze. A pusher whose
file set is re-landed by _another already-gated_ path may declare that with
`--fallback` instead of carrying its own floor.

Note also that the step shell is `bash -e {0}`: capture the gate's exit code
with `... || RC=$?`, never with a bare call followed by `RC=$?`, or the DEFER
path aborts the step and surfaces as a red run instead of a skipped push.

### Merge-queue wedge recovery — manual, one-shot only (#3456)

GitHub's merge queue has a rare silent-wedge failure mode: the head entry
sits in `AWAITING_CHECKS`, the synthetic
`gh-readonly-queue/main/pr-<N>-<sha>` branch exists, but the `merge_group`
workflow runs are never created (webhooks silently don't fire). Nothing
self-heals for ~3h (entry timeout), and the next head often wedges the same
way.

**There is no automated unsticker.** The old `queue-unstick.yml` /
`scripts/unstick-merge-queue.mjs` cron re-enqueued a "wedged" head
automatically, but **a dequeue + re-enqueue of the HEAD rebuilds its merge group
and CANCELS the in-flight `merge_group` run** (memory
`project_merge_queue_requeue_cancels_run`; that is the entry the unsticker
poked, which is why it was so destructive — appending a PR behind the head is
harmless by comparison). Even with its gates (12-min
stall + de-alias + a zero-`merge_group`-runs guard) the loop still produced
sustained cancellation churn during the 2026-07-18/19 recovery-PR drain — a
false-wedge detection cancels a live run, the head re-wedges, and it fires
again. It was removed in #3456. `auto-enqueue.yml` (grace 0) is the
responsive enqueuer; the shepherd/cron sweep is the backstop.

**Recovery for a genuinely dangling head** (confirmed `AWAITING_CHECKS`
with **zero** `merge_group` runs for its SHA for >12 min) is a **single,
manual, human/shepherd-initiated kick — never a loop**:

```bash
# Confirm the head is dangling first: AWAITING_CHECKS + zero merge_group runs.
gh api graphql -f query='{repository(owner:"loopdive",name:"js2wasm"){
  mergeQueue(branch:"main"){entries(first:5){nodes{
    pullRequest{number id} state position enqueuedAt}}}}}'
gh api 'repos/loopdive/js2wasm/actions/runs?event=merge_group&per_page=20' \
  -q '.workflow_runs[].head_branch'   # look for /pr-<N>-

# If dangling, dequeue + re-enqueue ONCE (App/user token, not GITHUB_TOKEN —
# a bot-token re-enqueue does not fire merge_group runs). Never repeat this
# in a loop; a push to main also rebuilds groups if this does not take.
PRID=<node-id-from-above>
gh api graphql -f query="mutation{dequeuePullRequest(input:{id:\"$PRID\"}){clientMutationId}}"
sleep 8
gh api graphql -f query="mutation{enqueuePullRequest(input:{pullRequestId:\"$PRID\"}){clientMutationId}}"
```

If a single kick does not re-fire the runs, the historical last resort is
admin-merging a few green low-risk PRs (repeated pushes to `main` rebuild
all groups on fresh bases) — **not** a ruleset disable/re-enable, which can
deepen the wedge. See the `project_dev_session_infra_gotchas` fix ladder.

### Conflicts are found before the queue (#9584)

A PR that conflicts with one ahead of it used to sit in the queue unbuilt, with its
branch locked, until the other one landed; only then was the conflict visible.
The sweep now merges a ready PR with the queued ones that share a file with it, and
leaves it out while one conflicts: `skip (conflicts-with-queued:#9405 (shared: …))`.
It writes a comment on the PR, once per head, also for a conflict with `main`.

**What to do:** wait until the PR named there has landed, then merge `main` once and
push. Do not merge the other PR itself: GitHub merges from one common ancestor, and a
PR with two of them can stay conflicting there while git merges it cleanly (#9907).

### The labels `priority` and `queue-check` (#9498)

**`priority`** — while an open PR carries it, `auto-enqueue` leaves every other PR
that conflicts with it out of the queue (#9579: a real merge conflict between the
two heads; sharing a file is not enough). All other PRs keep landing, and labelled
PRs go first. The log of the sweep names the PR waited for:
`skip (waits-for-priority:#9337 (they conflict; shared: …))`.

- It counts while the PR is **open**, also as a draft or on `hold`: a PR that fell out
  of the queue is overtaken exactly then. Take the label off a PR that is not
  going to land soon.
- To push to a queued PR, set `hold` (it takes the PR out of the queue) instead of
  closing it: a closed PR holds nobody back.
- It does not remove PRs that are queued already, and an enqueue by hand is not checked.

**`queue-check`** — runs the queue's own checks on a PR before it is queued: `CI` with
every ratchet and changed test file, and test262 against main as the queue compares
it. `scripts/queue-check.mjs` merges the PR into the current main on the branch
`queue-check/<PR>` and starts both workflows there. The results are the statuses
`queue check: CI` and `queue check: test262` on the PR's head. The label comes off at once;
set it again for another check.

- Set it **while the PR is a draft or on `hold`**, so that it is not queued meanwhile.
  Pending or red statuses also keep `auto-enqueue` away until the next push.
- A check takes as many runners as one queue entry (about 260 runner-minutes), so
  use it for a PR that combines others or changes much of the compiler.
- GitHub lets no workflow token push a changed workflow file. For such a PR run
  `node scripts/queue-check.mjs start <PR>` with your own login; a cloud session may not do
  it (its GitHub proxy refuses to create branches and statuses).
- It proves the state it tested. The queue still tests the final merge.

### `needs-manual-enqueue` — a PR that will never auto-enqueue (#3584)

`mergeStateStatus` is computed **relative to the querying token**. `BLOCKED`
does not mean "this PR is not ready"; it means "*you* cannot merge this PR
right now." For most causes that state clears on its own. For at least one it
never does — and because the ~30-min cron backstop uses the *same* app token,
it re-derives the identical `BLOCKED` and cannot recover the PR either. The PR
stays green, unlabelled, comment-free, with no failing check, and simply sits.

`scripts/enqueue-green-prs.mjs` now separates the two. A PR that is `BLOCKED`
with **zero failing and zero pending checks for ≥ 15 minutes** is logged as

```
- #N skip (BLOCKED — SUSPECTED PERMANENT (green-405m-still-blocked); …)
```

under a `::warning::` summary block, and gets the **`needs-manual-enqueue`**
label. Ordinary in-flight PRs log `BLOCKED — transient (...)` and stay quiet.

**Shepherd/lead action on that label — read it every sweep:**

```bash
gh pr list -R loopdive/js2wasm --state open --label needs-manual-enqueue
```

Each such PR needs **one** deliberate enqueue with a user PAT (the GraphQL
`enqueuePullRequest` mutation) — **check the queue first, and never loop**.
Checking first is the load-bearing part: adding a PR that is *not* yet queued
appends it behind the head and does not disturb the in-flight group, but
re-adding one that is **already in** that group rebuilds it and cancels its run
(re-verified 2026-08-02, `project_merge_queue_requeue_cancels_run`). The label
auto-clears if the PR later enqueues on its own.

`needs-manual-enqueue` is **not** in `HOLD_LABELS` and must never be added to
it: a hold would make `auto-enqueue` skip the PR permanently, turning the
warning into the stall it was reporting.

**Known failing population (observed, 2026-07-31):** PRs that are *both*
fork-head *and* touch `.github/workflows/**` — 4/4 needed a human enqueue.
Fork-head alone and workflow-touching alone both auto-enqueue fine. The
underlying cause is **not** established; do not act on a mechanism story.
See #3584 and the follow-up experiment in #3906.

### The host linked-harness oracle and honest audit lane — retired (#8057)

From 2026-09-17 the host (`gc`) shard cells ran with `TEST262_ORACLE_MODE:
linked` (#3451 slice 6, oracle v14), audited by the scheduled
`test262-honest-audit` lane. The JS-host Test262 lane is retired and both jobs
are deleted from main (#8057; preserved on branch `js-host-mode`). The only
linked-harness lane left is the dispatch-only standalone shadow
(`test262-standalone-linked`, `standalone_linked=true`), which never promotes.

### The standalone lane is gated inside `merge shard reports` (#1897)

The legacy matrix runs the `standalone` target (`--target standalone
--no-host-imports nativeStrings`, the pure-Wasm lane); its JS-host (`gc`)
cells and their guards are retired (#8057). `merge shard reports` merges the
standalone shard artifacts, builds the report, then runs the HARD inline
guards below. Because a failing step inside `merge shard reports` fails the
required check, every one of them gates **without any additional
required-check name** — no branch-protection change is needed to enforce them. (Not listed: the #2097 standalone high-water floor.)

| Inline guard                            | Lane           | Fails when                                                                                 | Tolerance                                       |
| --------------------------------------- | -------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| **Standalone regression guard (#1897)** | **standalone** | net (`improvements − wasm-change regressions`) < −15 vs `test262-standalone-current.jsonl` | tight (15) — holds the current standalone floor |
| Per-edition ratchet, completed edition  | standalone     | any non-passing row of a `completed` edition (ES5), minus its `exceptions`                 | none                                            |

**Why the standalone guard is separate and tighter.** Before #1897 the merge
queue gated only the host lane. The standalone lane runs in the same matrix
and its merged report is built, but nothing failed the merge when standalone
regressed — it was only measured _post-merge_ by the non-gating
`promote-baseline` job. A #1196 merge regressed standalone ~1,800 passes
(+5,582 `compile_error`) and slipped straight through, because the host
catastrophic guard's 200-test threshold never sees the standalone JSONL.
#1897 closes that gap with a standalone-specific net-regression guard at a
much tighter floor.

**Floor-holding, not absolute-target.** The standalone guard diffs against
`test262-standalone-current.jsonl` — the moving standalone baseline that
`promote-baseline` refreshes on every daily full run (on every push to main before
#7551, when this guard still gated PRs in the queue). So it pins **whatever
floor standalone is currently at**: a PR that leaves standalone unchanged
(net 0) or improves it (net > 0) always passes; only a PR that drops the
standalone net below tolerance fails. As standalone fixes land and the
baseline rises, the gate automatically holds the new, higher floor. This is
why the gate can be enforced even while standalone is below its long-term
target — it never blocks an improving or neutral PR.

**Flake tolerance.** The known standalone CI flake is `compile_timeout` under
load (tests near the 30s compile boundary flapping with runner pressure).
`scripts/diff-test262.ts` already **excludes** `compile_timeout` transitions
from its `Regressions with wasm-hash change` count, so the net the guard
gates on is structurally flake-free. The −15 tolerance only absorbs residual
baseline drift (corpus-version skew, `env::`-import nondeterminism); measured
real run-to-run standalone drift was 0 regressions / +3 improvements, so 15
sits well above the noise floor. The threshold is tunable via the
`STANDALONE_REGRESSION_TOLERANCE` env on the guard step.

### What blocks a pass→fail row (#6786)

Two rules, depending on whether the row's ES edition is **completed**
(`completed: true` in `scripts/test262-edition-ratchet-baseline.json`; ES5
today, the only one).

| Row's edition                 | Lane       | Rule                                                                                                                                                                                                                                                 | Where                                                                                                            |
| ----------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| not completed (ES2015 onward) | standalone | net ≥ −15 (#1897), plus the per-edition count ratchet: a ratcheted edition's pass count may not fall                                                                                                                                                 | `merge shard reports`                                                                                            |
| **completed**                 | standalone | **every row passes**, except the edition's `exceptions` (each with a reason)                                                                                                                                                                         | `merge shard reports` — per-edition ratchet                                                                      |

The js-host rows of this table (the net gate in `check for test262
regressions`, the host completed-edition per-row gate) and the host noise
quarantine they read are retired with the JS-host lane (#8057).

The completed-edition gate **refuses (exit 2) rather than check nothing**: no
test262 checkout to classify rows, a missing or empty results or baseline
JSONL, or a run with no row of a completed edition all fail the required check.
It never banks a baseline from a partial run and cannot lower a floor;
adding an exception or clearing `completed` is a reviewed hand edit to the
baseline JSON.

### Uncatchable-trap growth ratchet (#3189)

On top of the net/ratio/bucket gate, `scripts/diff-test262.ts` runs a
**per-category trap ratchet**: for each of the four uncatchable-Wasm-trap
`error_category` values — `null_deref`, `illegal_cast`, `oob`, `unreachable` —
it compares the candidate's population against the baseline's, and **fails the
gate (`exit 1`) on ANY growth in ANY trap category, independent of
`net_per_test`**. A net-positive PR that fixes 60 assertion-fails while
introducing 12 new `illegal_cast`s clears the net/ratio gate but is blocked
here. The rationale: a Wasm trap **escapes `try`/`catch`** and aborts the whole
test file (#3179 — a trap inside `assert.throws` poisons every test whose body
shares the pattern), so the "crash-free (traps → 0)" goal
(`plan/goals/goal-graph.md`) treats a trap as strictly worse than an ordinary
fail — the trap population may only shrink or hold. The failure names the
newly-trapping files. This applies in **both** the normal and the oracle
re-baseline branches (a genuinely new trap is a real regression regardless of an
oracle bump; the trap categories are not touched by any oracle reclassification,
so they stay comparable across a forward bump). **Decreases auto-bank** with no
per-PR baseline-bump merge conflict: the ratchet reads the committed baseline
jsonl that `promote-baseline` re-seeds on every daily full run (#1528/#3131, #7551), so a
trap fix lowers the floor automatically on the next promote — there is no
separate ratchet baseline file. Byte-identical (`wasm_sha`-unchanged) pass→trap
flips are excluded as CI runner noise, exactly like the `net_per_test` gate's
wasm-hash filter (#1222). The pure `evaluateTrapCategoryGrowth` logic is
unit-tested in `tests/issue-3189.test.ts`.

---

## 4. Linear history and merge mode

- **`merge` (merge commit) is allowed** — preserves the full branch graph;
  enables a clean revert path.
- **`squash` is allowed** — used for small fixup PRs where the branch
  history is noise.
- **`rebase` is disabled** — rebase-merging rewrites the PR commit SHAs at
  merge time, which breaks `.claude/ci-status/pr-<N>.json` (the file keys on
  the head SHA) and makes the per-commit CI history harder to follow.

Concretely: in the GitHub repo Settings → General → Pull Requests:

- [x] Allow merge commits
- [x] Allow squash merging
- [ ] Allow rebase merging (DISABLED)

The "Default merge mode" for repos without explicit `gh pr merge`
arguments is **merge commit**, matching what `dev-self-merge` invokes
(`gh pr merge <N> --admin --merge`).

---

## 5. Force-push policy — public `main` is append-only

**The public `main` branch is append-only. Its published history must NEVER
be force-pushed or rewritten.** This is a hard rule, above and beyond the
GitHub branch-protection settings below.

What this forbids:

- No `git push --force` / `--force-with-lease` to `main`.
- No rebasing, squashing, or amending of commits that are already published
  on `main`.
- No history-rewriting `git filter-repo` / `filter-branch` / subtree-split
  operations run against the public branch.

The only sanctioned way `main` advances is **appending** new commits via a
PR through the merge queue (§3, §4). The queue only ever fast-forwards or
adds merge commits on top of existing history — it never rewrites it.

**To undo a bad commit, fix forward with a revert PR** (`git revert` →
PR → merge queue). Never rewrite history to "remove" a commit.

**Rationale.** Rewriting published history breaks every external clone and
fork: their local `main` keeps the old lineage, so their next `git pull`
fails with "divergent branches" — through no fault of their own, and with
no clean recovery short of re-cloning. This already happened once (the
one-time public/private repository restructure force-pushed/rewrote
`origin/main`) and broke an external contributor's first `git pull`. We do
not do this again.

**The one exception** is a true emergency — e.g. a leaked secret or key
committed to history that must be expunged. That is a deliberate, announced
break, not a routine operation:

- It requires **explicit human sign-off**. An agent must NEVER rewrite public
  history on its own initiative.
- Watchers, contributors, and fork owners must be **notified in advance** to
  re-clone, and it is understood that all existing forks will diverge.
- The admin temporarily disables the ruleset, performs the push, re-enables,
  and the disable/re-enable is logged in the repo audit log.

**Non-exception (this is fine).** Resetting a _local_ throwaway checkout to
match the remote (`git reset --hard origin/main`) is always allowed — that
moves a local branch pointer and pushes nothing. It is not a remote history
rewrite and is unrelated to this rule.

### GitHub branch-protection settings backing this rule

- **Force-pushes to `main` are blocked** for all users.
- **Admins included**: the branch-protection ruleset is configured with
  `enforce_admins: true`. This prevents accidental destructive pushes from
  maintainer accounts.
- **Override path**: the emergency exception above — the admin temporarily
  disables the ruleset, performs the push, and re-enables. The
  disable/re-enable is logged in the repo audit log.
- **Branch deletion is blocked**: `main` cannot be deleted via API or UI.

---

## 6. Benchmark measurement, regression gate, and promotion

`benchmark-refresh.yml` measures the PR base and synthetic merge candidate
sequentially in one `ubuntu-24.04` job. Both checkouts use the same physical
runner and the same pinned Node 25.7.0, pnpm 10.30.2, Rust 1.94.1, Wasmtime
46.0.1 toolchain. This same-run A/B is the regression baseline; committed
timings from a different runner are not used for the PR verdict.

The refreshed set includes the representative internal strategy suite
(`latest.json`), playground warm and no-JIT charts, size and loadtime
artifacts (including the complete `loadtime/` asset directory), and the
freshly measured js2 Wasmtime/V8 hot-runtime rows and per-program AOT sizes.
Runtime regressions fail only when both the
JS-relative ratio and the absolute Wasm/strategy time cross the configured
substantial-regression thresholds. Deterministic sizes use a percentage
threshold plus an absolute-byte floor. End-to-end loadtime uses a wider 40%
joint runtime/JS-reference gate; individual compile-only microtimings remain
informational. A missing baseline row is a regression.

Javy and StarlingMonkey are post-merge, change-scoped comparison controls, not
compiler-regression gates. Pull requests always carry their last accepted
values forward and never rebuild or measure those lanes. After a push to
`main`, the workflow remeasures their cold/warm runtimes and module sizes only
when their benchmark corpus, auxiliary generator or host setup, componentizer
dependency, or pinned workflow versions changed in that push. Unrelated
`main` pushes and manual runs on unrelated revisions also carry the accepted
values forward unchanged, with the source commit recorded in every runtime
row. When measured, the job uses pinned Javy 8.1.1; Javy's single-entry dynamic
module uses dedicated warm wrappers that batch several calls inside one
exported `run()`, while the pinned Rust host uses a fresh instance for each
outer sample and normalizes the batch wall time per call.

Before either checkout is measured, the workflow copies any deliberately
carried auxiliary controls into an isolated runner-temporary baseline, then
removes every current-run output and the compiled `loadtime/` directory while
preserving `history.json`. Generators must recreate the complete set; only the
explicitly change-scoped auxiliary fields may be inherited, and missing or
invalid carry provenance fails packaging.

One limitation remains: the legacy, non-displayed
`wasm-host-wasmtime-module-size.json` summary has no generator and is not
represented as a freshly measured or promoted artifact.

Every packaged snapshot includes a manifest with `generatedAt`, the full
source SHA, exact tool versions, and the byte length and SHA-256 of every
artifact. Pull-request code runs with read-only repository permissions and
never enters the `baseline-promote` environment. The base branch's lifecycle
script packages, validates, and compares both PR snapshots, so a PR cannot
weaken its own verdict by editing the gate.

For the one introduction PR where the base branch does not yet contain the
lifecycle script, the workflow uses the base branch's existing playground
sidebar diff as its trusted gate and uses candidate code only to package and
validate the read-only candidate artifact. The full base-controlled lifecycle
gate activates after that change lands; candidate lifecycle code is never used
to decide a full comparison while a base lifecycle exists.

After an accepted push to `main` (or a manual refresh), a separate trusted job
downloads and validates the complete snapshot, verifies that `main` still
equals the measured source SHA, and promotes all files in one `[skip ci]`
commit through `MAIN_DEPLOY_KEY`. Promotion is unconditional after successful
main generation: the PR gate already made the regression decision, and
comparing main against an older committed snapshot would freeze an accepted
change. The job then explicitly dispatches `deploy-pages.yml`, because
`[skip ci]` suppresses push-triggered deployment.

### The website on runboxed.org (#9940)

After GitHub Pages, `deploy-pages.yml` publishes the same `dist/pages` as the
Cloudflare Worker `js2-website` on `https://runboxed.org`
(`website/cloudflare/`). The step needs the repository secret
`CLOUDFLARE_API_TOKEN` (Cloudflare's token template "Edit Cloudflare Workers",
limited to the one account and the zone `runboxed.org`) and skips itself
without it.

Cloudflare's free plan takes at most 20,000 files of 25 MiB each, and the site
has about 57,000. `website/cloudflare/assetsignore` leaves out the test262
sources and the raw result rows; the Worker reads those, and any path it does
not know, from GitHub Pages. So GitHub Pages has to stay on.

---

## 7. Mapping: required check → workflow → why

**Six contexts, verified against the live ruleset on 2026-08-01. Re-run this
rather than trusting the date** (this table said seven — it carried
`linear-tests`, which the ruleset has never contained, #3934):

```sh
gh api repos/loopdive/js2wasm/rules/branches/main \
  --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]'
```

| Required check                      | Workflow              | What it protects against                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cheap gate (main-ancestor + lint)` | `test262-sharded.yml` | fast pre-flight reject: lint + typecheck. The only code check a PR runs (#7558); it runs again in the queue, next to the test262 shards (#8796).                                                                                                                                                                                                                                                                                                   |
| `merge shard reports`               | `test262-sharded.yml` | **in the merge queue:** the IR-path current-edition per-test gate (#7551) — each PR validated on its own merge_group ref against the measurement of the commit its group was built on. **On the daily full run:** the legacy standalone lane's aggregate and gates (#1897, #2097, edition ratchet), not a merge gate — see §3. |
| `quality`                           | `ci.yml`              | merge queue and push only — `skipped` on a PR (#7558). Source quality regressions: lint, formatting, typecheck failures, IR fallback budget exceeded (#1376), the change-scoped ratchets, issue integrity, **the dogfood emitted-binary validation floor (#5336)** and, in the queue, the root test files the queued PR adds or modifies (#3008). Since #7563 these run as parallel `quality-lane` matrix jobs; `quality` fails unless all succeeded.                                                                              |
| `equivalence-gate`                  | `ci.yml`              | merge queue and push only — `skipped` on a PR (#7558). Semantic equivalence regressions across the sharded equivalence suite after the shard partials are merged. Each of the 8 shards runs its files in one fork per runner core (#7565) and logs its slowest files, with a warning for any file over 150 s: one file that slow sets the queue's clock, so split it.                                                                                                                                                                                                                                                                                                                                                                            |
| `check for test262 regressions`     | `test262-sharded.yml` | green no-op since the JS-host lane retired (#8057); publishes its context only. |
| `cla-check`                         | `cla-check.yml`       | CLA acceptance for external contributors while preserving internal and bot exemptions.                                                                                                                                                                                                                                                                                                                                                                                                |

**No `pull_request_target` (#7917, owner decision 2026-12-07).** GitHub
restricts `pull_request_target` on public repositories by default, and from
2026-12-02 22:41 UTC every run on it failed at startup, so `cla-check` never
posted. `cla-check.yml`, `auto-arm-merge.yml` and `passive-stack-retarget.yml`
run on `pull_request` with their former `types:`:

- Each checks out only a base ref (`github.event.pull_request.base.sha` or the
  default branch), never the PR head or the merge ref that is the
  `pull_request` default. The workflow YAML and its inline scripts do come from
  the PR merge commit, so a same-repository PR can edit its own gate. That is no
  escalation over a `push` workflow, but the CLA check for a same-repository PR
  now rests on trust: a write-access outside collaborator could edit
  `cla-check.yml` to pass. The `merge_group` re-check runs the same edited YAML,
  so it does not catch that.
  - The only mitigation that holds is CODEOWNERS plus a ruleset `pull_request`
    rule with `require_code_owner_review`, scoped to `.github/workflows/**` and
    `.github/cla/**`.
  - **Open owner decision; the residual risk is accepted until it is decided.**
- **`cla-check` runs for every PR, fork or not**, because a skipped required
  check counts as passing. It has two jobs, each with least privilege; the
  workflow default is `contents: read`.
  - **Verify job (`cla-check`).** It runs on `pull_request` for same-repository
    and fork PRs (a third of the queue comes from the team fork). It writes
    nothing on `pull_request`. Exempt or already-signed authors pass; anyone
    else fails with the instruction. The verdict is its own check run, named
    `cla-check` like the required context.
  - **Record job (`cla-record`).** It runs on `issue_comment` only and holds
    `contents: write` and `actions: write`. When the PR author comments the
    agreement phrase, it records the signature and re-runs the PR's failed
    verify run, which turns green.
  - **The PR-template checkbox alone no longer records acceptance.** A non-exempt
    author also posts that line as a comment, and the template says so.
- **External forks rest on a human.** A fork's `pull_request` run uses the
  fork's YAML, so a fork can define its own passing `cla-check` job, and
  `merge_group` runs the same YAML.
  - What stands in the way today is the maintainer who approves the fork's run:
    `approve-fork-runs.yml` auto-approves only `ttraenkler/js2`.
  - Auto-enqueue's author-trust gate also keeps untrusted authors out of the
    queue.
  - The durable fix is an **open owner decision**: a `workflow_run`-triggered
    verdict (default-branch YAML, posted by the ENQUEUE App), with the ruleset's
    `cla-check` pinned to that App's `integration_id`.
- `auto-arm-merge` and `passive-stack-retarget` need secrets, so their jobs
  carry the guard
  `github.event.pull_request.head.repo.full_name == github.repository`.
  - The retarget helper refuses a fork child before it takes the
    `stack-retarget-pending` label, so no label waits on a release that a fork
    cannot run.
- `auto-arm-merge` also runs on `synchronize`. GitHub runs no `pull_request`
  workflow while a PR has a merge conflict, so the push that resolves the
  conflict re-enforces a `hold` added meanwhile. It only takes held PRs and drafts
  out of the queue; since #9584 it arms no auto-merge.
- A PR with a merge conflict gets no `cla-check` until it merges `main`, which
  it must do before the queue anyway.
- `tests/issue-7917-no-pull-request-target.test.ts` pins all of this.

The CODEOWNERS file gates **who** can approve. The required checks gate
**what** must pass. Both must clear for a PR to merge.

### REQUIRED-AFTER-SEEDING: `issue-tests-gate` (#6783) — not yet a seventh context

`issue-tests-gate` (`root-suite.yml`, called by `ci.yml`; its check name is
`root-suite / issue-tests-gate`) is the known-failures ratchet over the ~4,400
root test files no required check ran (`tests/*.test.ts` minus the linear and
test262-runner files, plus `tests/ir/`). It scores each file red or green
against `scripts/issue-tests-baseline.json` — the files red on main — so it can
be required while main still carries red files:

- a file green on the baseline and red now fails it (a test-assertion failure
  or a file-level one: import, syntax or collect error, a worker that dies even
  when the file runs alone);
- a baseline file that passes now is reported **newly fixed** and leaves the
  baseline post-merge;
- an `it.fails` test that unexpectedly passes always fails it (#3340);
- a run it cannot score fails it: a shard partial missing, duplicated or from a
  different commit, or a file on disk that reached no shard's report.

A status change against the baseline only counts once a serial re-run of that
file reproduces it, so a flaky file neither fails a PR nor banks a premature
fix.

**Rollout is two-phase, because nothing can measure the suite before CI does.**

1. **Seed.** With no baseline file the gate runs in seed mode: it prints the
   full red list as the proposed baseline and exits 0, and both of its gate
   steps are `continue-on-error`, so a not-yet-required job can never make a PR
   `UNSTABLE`. The post-merge bank in `test262-sharded.yml` promote-baseline
   (`known-failures-gate.mjs --update-on-decrease --seed-if-missing`, run on the
   re-anchored tip like the other banked baselines) writes the file from a
   complete merged run of the landed commit — and refuses while that run has an
   integrity failure or an unexpected pass. It needs the merged partials
   `issue-tests-gate` keeps as `issue-tests-partials-<sha>`; a promote that
   finds none (the shards are slower than it, or a newer merge took this
   commit's place in the root-suite queue, #8546), or that defers its main commit
   while the queue is busy (#1951), simply leaves the bank to a later promote.
2. **Enforce.** From the first seeded commit both gate steps are fatal. An
   admin then adds the context to the ruleset with
   `scripts/enable-branch-protection.sh`, which appends its
   `REQUIRED_AFTER_SEEDING` list only when the baseline file exists. Until that
   is applied the live ruleset still has the six contexts above; the job's red
   result keeps a regressing PR out of the queue all the same, because a red
   check makes it `UNSTABLE`.

**Never edit the baseline in a PR** — main's bank is its only writer. A PR that
must leave a file red excuses it in its own `plan/issues/*.md` frontmatter, one
item per file with an ISO date and a reason (items without both grant nothing):

```yaml
known-failures-allow:
  - "tests/issue-1234.test.ts 2026-10-02 asserts the pre-#1234 shape; rewritten in #1240"
```

Because the baseline lags main, the gate honours allowances from every issue
file changed since the commit the baseline was measured at (`measuredAt`), not
only the PR's own, and the bank adds an allowed file once a measured run sees
it red. The same allowance is the recovery path for the one race the bank
cannot see: a PR that re-breaks a file another PR just fixed, before the fix
was banked.

### Dogfood emitted-binary validation floor (#5336) — a step, not a seventh context

`pnpm run check:dogfood-validation` runs as a **step inside `quality`** (its `ratchets` lane), so it
gates without changing the required-checks ruleset. It compiles the pinned
tarball entry of six npm-compat packages (no test execution, no upstream
clone) and fails when `compile.success` is true but the emitted binary is
rejected by `WebAssembly.compile`. That implication is a theorem about the
compiler, not a target — a module that codegens but will not load is always a
bug — which is why it needs no baseline and no golden number.

Why it exists: #5390 broke it for moment and survived **five merges with all
six required checks green**, because no check read `compile.validated`.
Measured cost: **25.7 s** in `quality` on a 4-vCPU `ubuntu-latest`
(concurrency 3, bounded by moment's ~13 s compile); since #7563 it shares
a ~2 min lane with the change-scoped ratchets. If it ever needs to become its own required context —
e.g. to move it off `quality`'s critical path — that is a ruleset change and
goes through §8, not through a workflow edit.

### Speed guard for Octane and Acorn (#9322) — a lane, not a seventh context

`quality-lane (speed)` compiles six Octane programs and Acorn (WasmGC and linear memory) with the compiler of the
commit a queue entry is built on and with the entry's own, and times both builds in turns on the same runner
(`benchmarks/speed-guard/`). It fails when a program takes more than 1.25 times as long or no longer runs. Only entries that
change `src/` are measured. It runs in the queue, not on main. A timed call has to contain several garbage collections
(#9914), so keep `CALL_MS` far above the 25 ms that one takes in Splay.

Every selected name gets a row. The timed count includes regressions. Equal bytes establish unchanged output
without a timing. A loss accepted by name is still counted as regressed or broken. A missing source, failing base
or invalid timing stays unavailable after retries. Partial coverage raises a warning and all available comparisons
still count. If no timing or byte comparison survives and an input is unavailable, the lane exits 2 (incomplete).
An unaccepted loss always takes priority and exits 1. Empty or unknown names in `--only` are errors.

- Reproduce: `pnpm run check:speed --base <commit> [--only richards,acorn-linear]`.
- Accept a loss in the PR's own issue file, by program and with a reason:

  ```yaml
  speed-regression-allow:
    - richards # 2026-12-25: <why>
  ```

### npm packages in the queue (#9679) — a lane, not a seventh context

`quality-lane (npm)` compiles the packages of `scripts/npm-corpus/guard.jsonl` and compares their calls with that file.
It fails when a package has no program any more (refused, or more than three times its compile time there plus a
minute), when a call that was right is not, or when a call gives a new wrong answer. Only entries that change `src/`
or the corpus are measured. It runs in the queue, not on main; all packages run once a day (`npm-sample-calls.yml`).

- Reproduce: `node scripts/npm-corpus/install.mjs && pnpm run check:npm [--packages qs,react]`.
- After an intended change or an improvement, copy the rows of `.tmp/npm-guard.jsonl` into `guard.jsonl`, the slowest
  package first, so that no long compile starts last.

### Temporal, Intl, libraries and linear memory in the queue (#9796) — two lanes, not new contexts

The queue's test262 run ends at ES2015 and measures WasmGC only. Two lanes cover a fixed sample of the rest, for entries
that change `src/` or what runs the sample. They run in the queue, not on main:

- `quality-lane (library)` compiles the Temporal and Intl library ahead, as the full runs do, and runs the test262 files
  of `scripts/library-guard/compiled-library.txt` on it. Those of `both-memories.txt` run on WasmGC and linear memory.
- `quality-lane (library-tests)` runs the root test files of `scripts/library-guard/root-tests.txt`: programs
  on a compiled library, typed arrays, `setTimeout`, and others that src-only changes have broken unseen.

Every listed file has to pass, so a file joins only when it is green on main: a red one parks every PR.

- Reproduce: `pnpm run check:library` (about 5 min on 4 cores, needs the test262 submodule), or
  `sh scripts/hooks/changed-root-tests.sh --run-list scripts/library-guard/root-tests.txt`.
- When a test is wrong on purpose, take its line out in the same PR and give the reason in the PR's issue file.

`benchmark-refresh.yml` (the playground perf gate) is not in the required-
checks list but its `pull_request` event path is a hard fail on regression
(§6). Promote it to required once we have a longer stable signal window.

---

## 8. How an admin applies this policy

The script `scripts/enable-branch-protection.sh` PUTs the repo **ruleset**
(`/repos/loopdive/js2wasm/rulesets/16700772`) with the JSON payload corresponding to
the rules above. It reads the live ruleset first and replaces only the
required-check list, preserving merge-queue parameters, conditions, enforcement
and bypass actors. Usage:

```sh
# Dry run — print the payload and curl command, no changes.
./scripts/enable-branch-protection.sh --check

# Apply (requires repo-admin token in GH_TOKEN or `gh auth login`).
./scripts/enable-branch-protection.sh
```

The script is idempotent: re-running it re-applies the canonical state.
Drift between repo settings and this file should be reconciled by running
the script, not by editing settings manually.

**Reconciled 2026-08-08.** This section previously said the script targeted the
**classic** branch-protection API and was therefore not what enforces `main`.
That was wrong on the first count: the script has targeted the ruleset endpoint
(`RULESET_ID=16700772`, the live one) since it was rewritten, so running it does
apply real enforcement. The classic endpoint does answer `404 Branch not
protected` for `main` — that is a fact about the classic API, not about this
script, and the two got conflated.

The second half of the old caveat was correct and has now been acted on: the
script's array listed `linear-tests`, which the live ruleset has never
contained (#3934). Left in place it was a loaded gun — a "reconcile the drift"
run would have silently promoted a seventh gate nobody decided to require. It
has been removed, so the array now states the six contexts actually in force.

Verification is still the rule over trust, since the ruleset can be edited in
the GitHub UI without touching this repo:

```sh
gh api repos/loopdive/js2wasm/rules/branches/main \
  --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]'
```

---

## 9. Relationship to the `dev-self-merge` skill

`.claude/skills/dev-self-merge/SKILL.md` defines a hook-based gate that reads
`.claude/ci-status/pr-<N>.json` and decides whether an agent invokes
`gh pr merge <N> --admin --merge`.

Once GitHub enforces the required checks listed in §1, the dev-self-merge
gate becomes a **UX layer**, not the merge authority:

- The skill still inspects per-PR ci-status JSON for agent-friendly
  summaries (net per-test deltas, bucket counts, regressions vs.
  improvements).
- The skill still escalates to the tech lead on bucket >50 / ratio >10% /
  catastrophic regressions.
- The skill no longer bears the responsibility of being the only hard
  block — GitHub's branch protection does that.

See #1391 (staleness escalation) for the prior state where the skill was
the sole hard-block path.

---

## 10. Releasing (npm + JSR)

Version tags (`v*`) drive `publish-npm.yml`, which publishes whatever
`package.json` `version` the tagged commit carries. Bump both packages in
lockstep with `node scripts/release.mjs <x.y.z>`, land a `release:` PR, then
tag the merge commit — the workflow's `verify-version` job fails the publish
if the tag and `package.json` versions disagree. Full flow: [releasing.md](releasing.md).

A `release:` PR is validated like any other: in the merge queue (#7558).

**Before tagging, the full test262 run must be green on the release commit
(#7551).** The merge queue only gates the IR current edition; the full run
(legacy matrix and full-corpus IR) is daily. Dispatch it by hand on `main`
with `gh workflow run test262-sharded.yml --ref main -f full_run=true` (the daily job set), then wait for `merge shard reports`,
`promote merged report to main baseline` and `merge complete IR standalone
measurement` to pass.
