---
id: 7707
title: "CI gap: src-only PRs redden untouched root tests unseen (issue-tests detector blind, queue runs changed files only)"
status: in-review
created: 2026-12-03
updated: 2026-12-16
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ci-hardening
related: [3008, 7518, 7558, 7705, 7706]
---

# Root tests go red on main unseen

Between 2026-11-28 and 2026-12-02 seven src-only merges reddened 18 rows in six root test files (#7705, #7706).
Nothing reported it:

1. **The queue** (`ci.yml` `quality-lane` root-tests shards, `scripts/hooks/changed-root-tests.sh`) and the pre-push
   hook run only the root test files a PR adds or modifies (#3008, #7558). None of the seven PRs touched these files.
2. **The post-merge detector** (`.github/workflows/issue-tests.yml`, full root suite in 12 shards against a baseline in
   `loopdive/js2wasm-baselines`) has failed every completed run since at least 2026-11-30 before its diff.

The owner answered the four open decisions on 2026-12-16 (below). (a) and (b) are implemented on this branch; the
one-time baseline re-bank is an owner action after it lands (see "Re-bank procedure").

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

## Owner decisions (Thomas, 2026-12-16 21:06 Berlin)

1. **RPC timeout:** in a batch where every file has ended, vitest's `Timeout calling "onTaskUpdate"` is a printed
   integrity warning, not a refusal, and it is not bisected. It still refuses in an incomplete batch, and so does any
   other unattributed error. Plan (a) as written.
2. **Baseline re-bank:** once, after (a) lands. Not by an agent (main is the sole writer of baselines): the owner runs
   it. The agent checks the new ids for naming drift and documents the procedure (below).
3. **Pin manifest:** a reviewed `scripts/prepared-agreement-pins.json` of about 15 files green on current main,
   budgeted at about 6 min per shard; the remaining red candidates are follow-ups (below).
4. **Ownership:** `changed-root-tests.sh` owns the manifest. Its `--list` adds the pins when the merge-base diff
   touches `src/ir/**` or the named seams (`src/codegen/registry/imports.ts`, `src/checker/oracle.ts`), deduplicated
   against the changed files. `select-changed-issue-tests.mjs` reads the same manifest.

## Result

Main had changed the scripts since 12-03 (#7860, #7876, #7894, #7901, #7907: deadlines, round-robin shards, bounded
bisection); none of it obsoleted the plan. Measured again on run 49846026665 (head 0215001e84, 2026-12-16): all 12
shards finished; the gate refused on 11 `onTaskUpdate` RPC timeouts plus one `vitest exited 1 … without an
attributable exit` from a batch with no red file, which is the exit the timeout itself causes.

**(a)** `scripts/known-failures-gate.mjs`: `classifyRunErrors(run, files)` returns `{ errors, warnings }`. A run error
whose first line is exactly `Error: [vitest-worker]: Timeout calling "onTaskUpdate"` is a warning when every file of
the batch ended and no ended file holds an assertion without a final verdict (`passed`, `failed`, `skipped`,
`todo`), and then accounts for the exit 1 and `failed` run end.
`runFiles` gains `onRunWarning`; one helper (`reportRunErrors`) serves the parallel pass and the serial re-runs, and
only errors are bisected. `scripts/issue-tests-gate.mjs` carries `runIntegrityWarnings` through the partials and
`mergePartials` and prints each as a `::warning` before the integrity check. Tests: `tests/issue-7014-integrity.test.ts`
(complete batch → warning; incomplete → refused; another error beside it → refused; merged partial with only
warnings reaches its diff; a warning does not excuse an error).

**(b)** `scripts/prepared-agreement-pins.json` (16 files, 516 s measured serially, ≈ 172 s per shard on this box) and
`scripts/lib/prepared-agreement-pins.mjs` (the one reader). `changed-root-tests.sh --list` puts the pins first, then
the changed files without repeating a pin, when `git diff --no-renames --name-only <merge-base>` matches a trigger
(without rename detection a file renamed out of a trigger path still counts there). Triggers: the owner's three
(`src/ir/`, `src/codegen/registry/imports.ts`, `src/checker/oracle.ts`) plus, from the review, every `tests/` helper a
pin imports, directly or not (a manifest test checks it), and the manifest itself, so a change that adds a pin runs
it. The 20-files-per-shard cap counts changed files only: the pins in a shard's list run on top. The selection of
every change fails when a pinned file or a file trigger is missing (the change that deletes or renames one fails, not
the next IR PR), and when the manifest cannot be read. The pre-push run (no `--list`) still runs the changed files only, so an IR push pays
nothing locally; the queue runs the pins. `select-changed-issue-tests.mjs --changed` drops the pins as it drops its own `PINNED`. Tests: `tests/hooks/changed-root-tests.test.ts` (#7707 rows, including a check that every
manifest path exists and the budget holds) and `scripts/select-changed-issue-tests.test.mjs`.

Dry run on this branch with one `src/ir/*.ts` edited: `--list` printed the 16 pins, then the branch's changed root
test. (The branch adds the manifest, itself a trigger, so the pins print without the edit too; the trigger-less case is
covered by `tests/hooks/changed-root-tests.test.ts`.)

### Pins: how they were chosen

All 22 measured files are green on a detached `origin/main` worktree (9bd67d301c5, 2026-12-16), each run alone with
the hook's invocation (`--pool=forks --poolOptions.forks.singleFork=true --dangerouslyIgnoreUnhandledErrors
--no-file-parallelism`, `JS2WASM_EVAL_ENGINE=interpreter`), after the root-tests lane's build steps. The 16 pinned
cover function values and closures, statements and expressions, object literals, built-in globals and strings. Left
out to stay inside the budget (green, measured): `prepared-array-push` 85 s, `issue-7564-prepared-math` 88 s,
`issue-7354-o1-define-property` 88 s, `issue-7354-c2-constructors` 70 s, `issue-7354-l0a-relational` 43 s,
`issue-7354-w-dynamic-home-conditional` 29 s.

### Follow-ups: red candidates

Of the 257 candidates (`issue-7354-*`, `issue-7487-*`, `issue-7579-*`, importers of
`tests/helpers/prepared-node-agreement.ts`), these 39 were red in run 49846026665's shard logs (0215001e84; not
re-run locally). Each needs a fix or stays out of the manifest: issue-7350-b3a-realm-wrapper-constructors,
issue-7350-slice1-expando-escape, issue-7352-arrays, issue-7354-f0-dead-top-level-bindings,
issue-7354-fa-function-values, issue-7354-h-script-var-dynamic-home, issue-7354-h2-script-binding-routes,
issue-7354-h2-written-function-declarations, issue-7354-l0c-annex-b, issue-7354-m-refusals,
issue-7354-o1-create-and-define-properties, issue-7354-o2-object-values, issue-7354-o2b-to-primitive,
issue-7354-o5-for-in, issue-7354-str-strings, issue-7354-str2-to-string, issue-7354-t2-non-reference-callee,
issue-7354-t2-typeof-standard-globals, issue-7354-ty-typeof-comparisons, issue-7354-u-abort-bodies,
issue-7354-u-prelude, issue-7452-prepared-property-function-value, issue-7486-kind-abort-sites,
issue-7489-function-caller, issue-7560-apply, issue-7560-bind, issue-7574-object-value, issue-7609-a1-kernel-seal,
issue-7609-a1-sealed, issue-7666-math-prepared, issue-7687-local-storage-join,
issue-7717-prepared-computed-arguments, issue-7771-prepared-json-parse, issue-7831-lexical-object-home,
issue-7833-prepared-export-function-carrier, issue-7928-prepared-dynamic-binding-patterns,
prepared-abrupt-assignment-rhs, prepared-unresolvable-reads, prepared-unresolvable-updates (all `tests/*.test.ts`).

### Drift check for the re-bank (2026-12-16)

Not a naming drift. Sources: baseline `issue-tests-baseline.json` in js2wasm-baselines (commit d7b661f, 1403 ids in
477 files) against the 12 shard logs of run 49846026665 (3504 failing ids, 11 unexpected passes; the logs name each
red file with its failure count).

- The id format (`<file> :: <full test name>`, `scripts/lib/issue-tests-ids.mjs`) has not changed since 2026-10-16.
- Of 1092 red files, 938 (3047 failing ids) have no baseline id at all, so their ids cannot be renamed baseline ids.
  154 are red in both; 88 of them with the same count.
- 323 baseline files are no longer red, and all of them still exist (none renamed or moved).
- Probe on main (the gate's own `runFiles` + `resultsToIds`): issue-1091, issue-1270, fast-arrays and issue-1767
  reproduce their baseline ids exactly; async-await and class-method-own-property-shadow (no baseline ids) fail 3 and 5
  tests under names in the same format.

So the ~3.3k new ids are real new failures (mostly files that went red since the baseline was banked), and the
re-bank absorbs them as known rot. Its diff deserves a skim for files that should be fixed instead.

### Re-bank procedure (owner)

Prerequisite: the 11 unexpected passes (stale `it.fails` sentinels, #3340) are promoted first. Until then the gate
exits 1 on them before its diff, and `--update` refuses to write.

```bash
# 1. After this PR lands: a complete run on main (or take the next cron run).
gh workflow run issue-tests.yml --ref main
RUN=<that run's id>            # gh run list -w issue-tests.yml -b main -L 1
# 2. Its partials and the baselines repo.
gh run download "$RUN" -p 'issue-tests-partial-*' -D /tmp/issue-tests-partials
git clone git@github.com:loopdive/js2wasm-baselines.git /tmp/js2wasm-baselines
# 3. Re-bank from a checkout of that run's head. Refuses on any run error or unexpected pass.
MERGE_PARTIALS_DIR=/tmp/issue-tests-partials \
  ISSUE_TESTS_BASELINE=/tmp/js2wasm-baselines/issue-tests-baseline.json \
  node scripts/issue-tests-gate.mjs --update
# 4. Review and push.
git -C /tmp/js2wasm-baselines diff --stat
git -C /tmp/js2wasm-baselines commit -am "issue-tests: one-time re-bank after #7707 (run $RUN)"
git -C /tmp/js2wasm-baselines push
```

### Review (forked-context `code-review`, high, 2026-12-16)

- Round 1: bisection could no longer locate an `onTaskUpdate` timeout refused in an incomplete batch (each half
  that completes reclassified it as a warning). Fixed: the halves match warnings too; test added.
- Round 2: (1) the manifest and the pins' helper did not trigger the pins: fixed (triggers above). (2) a deleted pin
  would park the next IR PR: fixed (selection fails on a missing pin). (3) pins appended last were dropped first by
  the per-shard cap: fixed (pins first). (4) an RPC timeout the reporter tags with a file (`[raised while running …]`)
  is not tolerated: rebutted. Every timeout in runs 46952196604 and 49846026665 is bare, and the owner's decision
  keeps the tolerance to exactly that error; a tagged one names its file and stays a refusal, like any other tagged
  error.
- Round 3 (fresh-context review, 2026-12-16): F1 pins shared the per-shard cap: the cap now counts changed files
  only. F2 rename detection hid a file renamed out of a trigger: `--no-renames`, and a missing file trigger fails the
  selection. F3 an RPC timeout excused exit 1 even when an ended file held a pending assertion: it is then refused.
  F4 the pin CLI compared an unresolved argv path: `realpathSync`. F5 the pins' other helpers did not trigger:
  every transitive `tests/` helper is a trigger, checked by a test. F6 test-only wrapper and inaccurate comments
  removed, tests tightened. F7 `ci.yml` notes that `--list` runs the runner's preinstalled node.
