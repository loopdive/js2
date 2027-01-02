# js2wasm

TypeScript-to-WebAssembly compiler using WasmGC.

This file holds the rules. Detail, rationale and incident history are in
[docs/agent-handbook.md](docs/agent-handbook.md) (same section names), CI detail
in [docs/ci-policy.md](docs/ci-policy.md), agent commit rules in `AGENTS.md`.

## Strategy and coordination across sessions

**Read [plan/STRATEGY.md](plan/STRATEGY.md) first.** It sets the goal, the target
structure, the rules and the way sessions work together. Where an older plan
says something else, it wins. The goals, the tasks and the folders each one
holds are on the **board**, the description of
[coordination PR #8775](https://github.com/loopdive/js2/pull/8775). Write your row
there before you start, and set it to `free` when you stop.

Read the latest comments in that PR at session start. Sync there after each task and before restructuring a shared
module, changing CI or merge policy, or updating, closing or releasing another
lane's PR. The coordination PR stays open as a draft.

## ⚠ Direction: standalone only — the JS-host lane is being sunset (project-lead decision, 2026-10-10)

**Applies to every session and agent.** All new work targets the two no-host
targets only:

- **`--target standalone`**: pure WasmGC, no JS host.
- **The Linear/WASI native backend**: `src/backend/linear/`.

Consequences:

- **No new JS-host work.** Do not add JS-host IR paths, new host imports, or
  host-only fast paths. Do not prioritise test262 host-lane (`gc`) results
  over standalone.
- **Existing JS-host code stays until it is retired.** Do not delete it
  opportunistically: removing it needs its own reviewed change. Until then,
  keep gc output byte-identical when you change shared code.
- **One native semantic core (#6708).** Every environment compiles with the
  same Wasm-native core. (The JS environment's value adapter and host
  accelerators left main with #8057; branch `js-host-mode` keeps them.)
  No new feature may depend on a host semantic import.
- **There is one compiler: the IR path** (`src/ir/`), with two backends that
  both stay, `src/backend/wasmgc/` and `src/backend/linear/`. The old
  direct-AST compiler was removed (#8896); branch `direct-codegen` keeps its
  last version, 0.71 is the last release with it. What the IR path lacks is an
  error that names it, never a silent fallback. See
  [docs/architecture/codegen-axes.md](docs/architecture/codegen-axes.md).

## ⚠ Every PR refactors the code it touches (project-lead rule, 2026-12-23)

**Applies to every session, agent and PR, not only to `src/ir/`.** A PR leaves
the code it touches slimmer and more modular than it found it, with no
regression in functionality or performance.

- **Scope: the code the PR touches.** Remove duplication and dead code there,
  split long functions and mixed concerns, reuse existing helpers. Clean-up of
  code the PR does not otherwise touch gets its own issue.
- **No regression in functionality.** A pure refactor keeps the emitted Wasm
  byte-identical; otherwise the scoped tests show that behaviour is unchanged.
- **No regression in performance.** When a hot path changes (compiler or
  emitted code), measure before and after.
- **Say it in the PR body:** what was simplified and how the absence of
  regressions was checked, or in one line why there was nothing to simplify
  (e.g. a docs-only PR).

## ⚠ General rules before special cases (project-lead rule, 2027-01-01)

**Applies to every session, agent and PR.** The project prefers one abstract
rule, implemented once, over a special case for each situation: for example
one rule for what a constructor stores, in place of one for each way to write
a class.

- **The author asks first.** Is the new case, arm, flag or special path an
  instance of a rule that the code already has, or should have? Then the PR
  builds or extends that rule, and removes the cases that it replaces.
- **Before the merge, a reviewer asks again** whether the solution can be
  generalized into a more abstract rule. Under `src/ir/` and `src/backend/`
  this is part of the adversarial review below. Every other PR that changes
  code gets the question from a reviewer who did not write it (a review agent
  with fresh context, or a person), before it is opened as ready or its `hold`
  is released.
- **A solution that the review finds too specific is generalized before it is
  merged.**
- **Say it in the PR body:** the general rule that the change states or
  extends, or that the review found nothing more general.

## ⚠ The compiler's layers do not grow (project-lead decision, 2026-12-31)

**Applies to every PR that changes `src/`.** `check:loc-budget` fails a
change-set that adds code lines to a layer of the compiler (#10761). Blank
lines, comments and imports do not count, so explaining and splitting are free.

- **middle**: `src/ir/`
- **built-ins**: `src/stdlib/`, `src/ir/program/dynamic-*`, `src/ir/realm/`,
  `src/ir/realm-library/`, `src/runtime/wasmgc/values/`,
  `src/backend/wasmgc/resources/`
- **output**: the rest of `src/backend/` and `src/runtime/`, and `src/wasm/`,
  `src/emit/`, `src/native/`, `src/link/`

Generated sources and the rest of `src/` are not budgeted.

- **Offset first.** Take as many code lines out of the same layer as the PR
  adds. A layer that shrinks does not pay for one that grows.
- **A grant is the exception.** Where the growth cannot be offset, state it in
  the frontmatter of the PR's own issue file, with the number and the reason:
  ```yaml
  layer-budget-allow-middle:
    count: 412
    reason: "2026-12-31: why this cannot be offset here"
  ```
  One key per layer: `-middle`, `-built-ins`, `-output`. Grants can only use room
  below the weekly ceilings in `scripts/weekly-layer-limits.json`. At each weekly review
  lower each ceiling to the smaller of its previous value and the measured size.
  If a layer already exceeds its ceiling, reduce it in stages without further growth.
- `node scripts/check-loc-budget.mjs --layers` prints the size of each layer;
  `scripts/lib/layer-budget.mjs` defines them.

## ⚠ IR path: code quality comes first (project-lead rule, 2026-10-22)

**Applies to every change under `src/ir/` and `src/backend/`.** Quality
outranks coverage: never support a construct sooner at the cost of messier
code.

What "clean" means here:

- **Modular.** One concern per module, following the IR layering (core,
  dialects, selection, lowering, backend). A new arm goes next to its
  siblings, in the same shape: same file layout, same naming, same helper
  pattern.
- **No duplication.** Before adding a predicate, wrapper, lowering arm or
  helper, look for an existing one and extend it. Two arms that differ by a
  name or a flag become one parameterised arm. Copy-paste is a defect, not a
  shortcut.
- **No AI slop.** That means:
  - no long files or functions (split by concern instead of growing them);
  - no inconsistent structure between sibling arms;
  - no defensive branches for cases that cannot occur;
  - no speculative abstractions with one user;
  - no dead parameters;
  - no comments that narrate the code instead of explaining why.
- **Keep compiler units small.** Up to 80 lines per function, 500 per file,
  and 40 direct TypeScript sources per folder, including package sources.
  Existing oversized units can only shrink. Grants cannot override these limits.

How it is enforced:

1. **Design.** Every IR issue's `## Implementation Plan` states the target
   structure before code is written:
   - which module the change lives in;
   - what it reuses, and what duplicate it removes;
   - an acceptance criterion for code quality, next to the correctness
     criteria.
2. **Adversarial review.** Before a PR's hold is released, run a review agent
   with fresh context. Give it the diff and the plan, not the author's
   conclusion, and ask it to prove the quality goal was **not** met:
   duplication, misplaced code, oversized units, inconsistent structure,
   needless branches, a special case where one general rule would do. Every
   finding is fixed or rebutted in the PR before release. Record the review
   verdict in the PR body.
3. **Leave it better.** The rule above (every PR refactors the code it touches)
   applies: fold a duplicate you touch into the shared helper in the same PR.

## ⚠ Foundations first (project-lead decisions, 2026-11-15 and 2026-11-16)

- **Build the mechanisms many files need, before narrow slices.** A slice for
  one error message is taken only when a compile run shows its yield.
- **Measure before planning.** A yield number in a plan comes from a run on
  current main, with its date and head. An estimate is labelled as one.
- The merge queue gates on test262 under `TEST262_COMPILER_PATH=ir` for every
  numbered edition, including the draft (#10335). A confirmed regression
  parks the PR. CI measures the whole corpus daily.
- **What still holds:** standalone only; the code-quality rule above; no
  regression in test verdicts or in a completed edition.

## Answering style

Be concise. Lead with the answer, then only the context needed to act on it.

- **No repetition.** Do not restate the question, re-explain what you just did,
  or repeat a caveat you already gave.
- **No long prose.** Prefer a sentence or a short list over a paragraph, and a
  table over a list when comparing.
- **Match the question's size.** A yes/no question gets a yes/no plus the one
  fact that makes it actionable.
- **Introduce terminology with a quick example.** The first time a term of art
  appears (demote, claim, merge-queue park, …), attach a one-line concrete
  example — e.g. "the queue _parks_ the PR (it gets a `hold` label because a
  test that passed before fails on the merged state)".
- Brevity is about redundancy, not omission. A real failure, an unverified
  assumption or work deliberately left out is still stated plainly, once.
- **Plain language to the stakeholder.** No jargon, no empty phrases, gist
  first. Codenames, gate names and spec terms only when the reader must act on
  them, then with a one-line gloss.
- **Numbers name their source.** When you quote a figure, name the artifact it
  came from and when it was made; a delta without a base run you executed is
  attribution, not measurement.

## Hooks and ratchet gates — never skipped, always before the commit

**Never pass `--no-verify` to `git commit` or `git push`.** If a hook is slow,
use the sanctioned `SKIP_SLOW_PRECOMMIT=1` (the fast checks still run) and run
the heavy gates by hand.

Run every source-ratchet gate BEFORE committing, chained so a failure blocks:

```bash
node scripts/check-loc-budget.mjs && node scripts/check-func-budget.mjs \
  && node scripts/check-coercion-sites.mjs && npm run -s check:oracle-ratchet \
  && npm run -s check:dead-exports && git commit ...
```

- **Never pipe a command whose status you need** (`gate | tail` reports
  `tail`'s status). Run bare, or `>out 2>&1; echo $?`.
- **Simulate CI's base too**: CI diffs the merge preview, not your fork point.
  `LOC_GATE_BASE=$(git rev-parse <upstream-main-tip>) node scripts/check-loc-budget.mjs`
  (same variable for `check-func-budget`). A grant that lives in an issue file
  your PR does not modify does not count: restate it in a file the PR touches.
- Run `check:dead-exports` after any merge resolution that takes upstream's
  version of a mechanism.
- Growth allowances go in the PR's own `plan/issues/*.md` YAML frontmatter with
  a dated rationale. **Never** edit `scripts/*-baseline.json` (main is its sole
  writer).
- **The pre-push hook is the only check of your code before the merge queue
  (#7558).** PR CI runs the cheap gate and `cla-check`. The hook runs typecheck,
  lint, format, the ratchets, size budgets, issue-id checks against main and open
  PRs, the compiler boundary inventory (a new `src/` file takes the
  rule of its folder in `scripts/compiler-boundaries.json`; only an exception needs a row), and each added or changed root test file
  in isolation. The time bound scales with the number of files and timing out fails the push (#7669).
  `CHANGED_ROOT_TESTS_JOBS=<n>` sets the test concurrency. The hook has no skip
  flag. It skips deletes and tags, and refuses a non-HEAD pushed branch, a dirty
  tracked tree, a missing main ref or a box without `timeout`/`gtimeout`.
- Use `CHANGED_ROOT_TESTS_BASE` when the checkout's main ref differs from its
  actual base. Earlier tests are outside the selected range. Confirm the push
  with `git ls-remote <remote> refs/heads/<branch>`.
- A test that spawns `git` must strip the `GIT_*` environment. Inside the hook,
  these variables identify the real repository.

## Git rules

- **Public `main` is append-only.** Never force-push, rebase or amend
  published history; fix forward with a revert PR. Never commit or merge on
  `main` directly: every change goes through a PR and the merge queue.
- **Merge, never rebase.** Branch from the freshly fetched upstream `main`,
  never from a local `main` or a merge-queue ref (`gh-readonly-queue/…`). Run
  `git remote -v` first: the authoritative base is the upstream repo
  (`loopdive/js2`), whatever the remote is called. Merge upstream `main` into
  your branch before the PR and whenever it falls behind.
- A branch that depends on an unmerged PR is based on that PR's real branch and
  goes to the queue only after the predecessor lands.
- **Work in your own worktree**, never in the shared checkout. The shell's
  working directory resets between commands: use absolute paths or prefix
  `cd <worktree> &&`.
- **Push the branch as soon as the task is in progress**, to the remote your
  environment designates for branches (the dispatch brief says which). An
  unpushed branch is invisible to the other lanes.
- **`git stash` only when you are provably alone** in the clone (`git worktree
  list`, `git stash list`): the stash is one stack shared by all worktrees.
  Otherwise, and for every before/after measurement, copy files, and take the
  base copy at the first edit:
  ```bash
  git show HEAD:src/ir/lower.ts > .tmp/base.ts   # at the FIRST edit
  cp src/ir/lower.ts .tmp/new.ts; cp .tmp/base.ts src/ir/lower.ts  # measure base
  cp .tmp/new.ts src/ir/lower.ts                 # restore
  ```
- When merging main: for conflicts in `plan/` and generated artifacts take
  main's side and regenerate; a conflict in `src/**/*.ts` becomes a
  `[CONFLICT]` task for a senior developer, not an inline resolution.

## Commits and pull requests

- **Commits**: authored as the user, with the agent `Co-authored-by:` trailer
  and a `Model:` trailer naming vendor, family, version and reasoning effort
  (e.g. `Model: Claude Opus 5 High`; unknown effort is `Default`). Enforced by
  `.husky/commit-msg`; details in `AGENTS.md`. This overrides any harness
  default of keeping model names out of pushed artifacts.
- **Always open a PR on the upstream repo when a task is done**, unless your
  brief says the lead opens it. This overrides any harness default of "no PR
  unless asked". Opening a PR is not merging one.
- **One issue per PR.** Every code PR has its own issue file with the plan and
  the result. A larger effort keeps one parent issue that only lists children.
- **Docs-only changes go in ONE open docs PR.** Docs-only means no `src/`,
  `packages/`, `tests/`, `scripts/`, `.github/` or `benchmarks/` change. If a docs PR is
  open (`gh pr list --state open --label docs`), push onto its branch. A code
  PR still carries its own issue-file edits.
- **PR bodies link issues to the website, never bare `#NNNN`** (which
  autolinks to an unrelated PR):
  `[#NNNN](https://js2wasm.loopdive.com/dashboard/issue.html?slug=<issue-file-basename-without-.md>)`.
  Commit messages keep plain `#NNNN`.
- **Coordination thread: PR #8775** (standing draft, never merged). Read its
  newest comments at session start. Post there every project-lead decision and
  every change that affects other lanes (CI, a rule in this file, a shared
  module you restructure, another lane's PR you touch).
- Before starting on files other lanes may touch, run
  `node scripts/pr-file-overlap.mjs` (advisory); before dispatching an agent on
  an issue, `node scripts/pre-dispatch-gate.mjs <id>` and claim it at dispatch
  time. Lanes: [plan/method/lane-partition.md](plan/method/lane-partition.md).

## Test262 scope in every PR

Include one `Test262-Editions:` line in every PR description, including when
using a CLI that skips the template. Choose the standalone IR scope as follows.

- `Test262-Editions: default` selects the earliest edition whose standalone IR
  pass rate is below 100%. This advances as editions reach 100%.
- `Test262-Editions: <=ES2015` requests all editions through ES2015 inclusive.
- `Test262-Editions: ES5, ES2017` requests exactly those editions, skipping ES2015
  and ES2016. Include the default edition explicitly if it is needed in a list.

Use the default unless work on a later edition needs an explicit scope.
Report actual runs separately. The declaration expresses intent. Until the
queue reads it, verify the scope in the workflow run before claiming coverage.

## CI and the merge queue

- **A green PR proves almost nothing: the merge queue is the only gate.** On a
  PR only `cla-check` and the cheap gate (typecheck and lint) really run;
  `quality` and `equivalence-gate` report `skipped`, and the two test262 checks
  are green no-ops. All six required checks run for real in `merge_group`. A
  skipped required check satisfies the rule, so judge readiness by
  `mergeStateStatus`, not by counting successes.
- The six required checks (one line, read by `tests/issue-3934.test.ts`):
  `cheap gate (main-ancestor + lint)`, `quality`, `equivalence-gate`, `merge shard reports`, `check for test262 regressions`, `cla-check`.
  Re-verify against the live ruleset:
  `gh api repos/loopdive/js2/rules/branches/main --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]'`
- **Agents never enqueue and never re-enqueue.** The server-side
  `auto-enqueue.yml` enqueues every eligible PR: not draft, no `hold` label,
  mergeable, and **zero failing checks, required or not**.
- **Labels for a PR that must not be overtaken** (docs/ci-policy.md, §3): `priority`
  keeps PRs that conflict with it out of the queue while it is open;
  `queue-check` runs the queue's checks on a draft or held PR before it is queued.
- **Verify the PR is eligible before you stand down**
  (`gh pr view <N> --json mergeStateStatus,isDraft,labels`): `CLEAN` → done.
  `UNSTABLE` → re-run the failed job. `BEHIND`/`DIRTY` → merge upstream `main`
  and push. A draft is never refreshed or enqueued.
- **A `hold` label from `github-actions[bot]` with an
  `auto-park-bot:merge-group-failure` comment is a real regression** found on
  the merged state. Read the cited run and name the failing gate before you
  touch the label; fix on the branch. It is not your own manual `hold`. A held
  PR is never picked up again automatically.
- The queue's test262 gate is the IR path on every numbered edition
  (`gatedThrough: "all"` in `scripts/test262-current-edition.json`), per test,
  against the base commit. Every other test that was ever green is measured
  after the merge (`test262-protected.yml`, #8864): a loss labels the PR
  `post-merge-regression`. To move a test out of the edition on purpose, list
  it with a reason in `scripts/test262-edition-reclassified.json` in the same PR.
- The queue also times Octane and Acorn against the base commit (`quality-lane (speed)`, #9322): 1.25 times as long
  parks the PR. Check with `pnpm run check:speed`; accept a loss with `speed-regression-allow:` (docs/ci-policy.md §7).
- Do not run the full test262 or the full vitest suite locally as a dev agent:
  run scoped checks.
- Required-check list, cadence, park handling, queue recovery:
  [docs/ci-policy.md](docs/ci-policy.md) §1, §3, §7. Shepherd and lead duties:
  handbook, "PR-queue shepherd".

## Issues

- Issue files are flat: `plan/issues/<id>-<slug>.md`. Sprint and status live
  only in frontmatter (`plan/issues/SCHEMA.md`):
  `status: ready|in-progress|in-review|done|wont-fix|blocked|backlog`.
- **New ids come only from the allocator, never hand-picked:**
  `NEW=$(node scripts/claim-issue.mjs --allocate --by <owner>/<agent>)`.
  Read its last output line (`claim-issue: OK` / `REFUSED` / `FAILED`), not a
  piped exit status. Exit 3: claimed by someone else. Exit 4: already done on
  main. Exit 7: unknown, re-read with `--check` and do not retry blindly.
  All flags and exit codes: handbook, "Project Structure".
- **Status lifecycle:** set `in-progress` when you claim. The implementation PR
  you self-merge sets `status: done` and `completed:` itself (nobody can commit
  after the queue lands it). `in-review` is only for a PR someone else merges.
  A merged PR is `done`.
- Every issue gets an `## Implementation Plan` before code (measurements,
  exact functions and files, acceptance criteria).
- After a merge also update `plan/log/dependency-graph.md` and
  `plan/issues/backlog/backlog.md` where the issue is listed. Goals form a DAG
  (`plan/goals/goal-graph.md`): work only on issues whose goal is active.

## Running tests

- One file: `npm test -- tests/issue-277.test.ts` (all: `npm test`, may run
  out of memory on a small box).
- Equivalence: `node scripts/equivalence-gate.mjs` (`SHARD=1/8` for one
  slice), gated against `scripts/equivalence-baseline.json`.
- Test262: `pnpm run test:262` (own worktree, results in `benchmarks/results/`).
  In a container: `JS2WASM_LOCAL_CI=1 ./scripts/local-ci.sh`.
- IR path: set `TEST262_COMPILER_PATH=ir`.
- **Ad-hoc probe, debug and repro files go in `.tmp/`** (gitignored, not picked
  up by vitest), never at the repo root or under `tests/`.
- Before spawning agents or heavy runs, respect the load gate
  (`.claude/hooks/pre-agent-spawn.sh`: it blocks a spawn at high 1-minute load;
  `JS2WASM_MAX_LOAD` overrides) and check `free -m` "available".

## Test262

- Local runs leave `TEST262_ORACLE_MODE` unset (the honest whole-assembly
  oracle). A CI lane that sets `TEST262_ORACLE_MODE=linked` links each test
  against a precompiled harness: set the same variable to reproduce its
  verdict; a small disagreement between the two is expected.
- `tests/test262.test.ts` has no assertions; conformance is read from the report.
- **`shouldSkip` (`tests/test262-runner.ts`) skips exactly this, and nothing
  else.** Re-verify in the runner before editing this list:
  - `_FIXTURE.js` helper files
  - `HANGING_TESTS` (an explicit per-path set, empty today)
  - `language/import/import-defer/`, off the IR path only
  - anything `classifyTestScope` calls a **proposal**, unless
    `TEST262_INCLUDE_PROPOSALS=1`

  Everything else runs and counts: `eval`, `with`, top-level await, Proxy,
  SharedArrayBuffer, Temporal, WeakRef, FinalizationRegistry, dynamic
  `import()`. Never dismiss a failure as "CI skips these".
- **A completed edition allows no regression.** An edition with
  `completed: true` in `scripts/test262-edition-ratchet-baseline.json` (ES5
  today) must pass every row in every run, without tolerance and without a
  net-positive argument. `--update` never lowers a number; lowering a floor,
  adding an `exceptions` row or clearing `completed` is a reviewed hand edit
  with a reason. A partial run is never banked.
  `pnpm run check:edition-ratchet -- --results <run.jsonl> [--compare <baseline.jsonl>]`.
- **The full IR run measures every test file of test262 (#9306)**, `staging/` and
  `intl402/` included. These two and the proposals are groups of their own: never
  part of an edition, of the official total or of the merge queue's gate.
- Baselines are fetched, not committed: `node scripts/fetch-baseline-jsonl.mjs`
  (reports the age of what it served; a failed download that falls back to the
  cache is not a confirmation). Do not hand-commit
  `benchmarks/results/npm-compat.json` or any CI-refreshed artifact.
- Cadence, baseline files, the ratchet's properties: handbook, "Test262".

<!-- AUTO:conformance-start -->

**test262 conformance**: 39,379 / 48,232 (81.6 %)

<!-- AUTO:conformance-end -->

## Packages

The compiler is moving from `src/` into packages of this repository, one each
for the IR, every front end and every backend (project-lead decision,
2027-01-01, #10820). [packages/README.md](packages/README.md) says how a
package is declared and how a folder moves into one.

- A file below `packages/` imports another package by its name
  (`@loopdive/js2-core/ir/builder.js`). A file in `src/`, a test or a script
  imports a package's file by its path.
- `pnpm run check:package-imports` holds every import between packages to the
  packages' manifests: `dependencies` and `exports`.
- Move a folder with `node scripts/move-to-package.mjs`, never by hand. A
  branch that was open during a move merges `main` and runs the same command.

## Codegen patterns

- **New code that needs type info uses the oracle (`src/checker/oracle.ts`),
  not the raw TS checker.** Raw `checker.getTypeAtLocation` calls trip the
  oracle-ratchet gate; grant `oracle-ratchet-allow:` only when the query needs
  raw `ts.Type` identity the oracle cannot express.
- Add a new opcode to the `Instr` union instead of casting: the emitter's
  `default` case is a `never` exhaustiveness check.
- JavaScript's conversions (ToString, ToNumber, ToPrimitive, …) have one
  implementation each, in the runtime. Use the IR's instruction or runtime
  operation; `check:coercion-sites` counts new mentions of their functions.

## CLI Flags

- `--target <t>` — the output target: `standalone` (default since #8089), `wasi`, `linear`; the JS-host targets `web`, `node`, `deno` and `gc` (and `--allow-fs`, `--host-accelerator`) are compile errors naming branch `js-host-mode` (#8110)
- `--target wasi` — emit WASI Preview 1 imports (fd_write, proc_exit) instead of JS host
- `--standalone` — shorthand for `--target standalone` (the default): pure WasmGC, no JS host, no WASI
- `--optimize` / `-O` — run Binaryen wasm-opt on compiled binary
- `--optimizer llvm` — with `--target linear`: LLVM (clang 18 or newer) optimizes the module before wasm-opt (#10170)
- `--guard-keys` — `object[key]` finds only what the program stored, never a prototype or a built-in (#9190)
- `--freeze-built-ins` — freeze `Array.prototype`, `Object.prototype`, `Math` and all other built-ins before the program runs (#9262)
- `--reach`, `--accept-reach <file>`, `--check-reach <file>` — list what each npm package can reach, write that list, or refuse a build where it grew (#9859, `docs/package-reach.md`)
- `--omit-function-source` — leave the source texts of functions out; `toString` then answers `function () { [native code] }` (#9894)
- `--no-quickjs` — never link QuickJS, which otherwise runs the `eval` and `Function` texts that only run time knows; they throw then (#10218, `docs/run-time-code.md`)

`src/cli.ts` (`--help`) is the authority for the flag list;
`scripts/check-claude-md-paths.mjs` fails when a flag named here is not parsed
there.

## Team

- Team name is always `"js2wasm"`. Long-running devs are teammates; a one-shot
  writer or reviewer is a subagent. Every writing agent is spawned with
  `isolation: "worktree"`.
- Skip tasks owned by others or tagged outside your role (`[SENIOR-DEV ONLY]`,
  `[ARCH]`, `[PO]`, `[PAUSE]`). Contact the lead only when the task list is
  empty, you are blocked for more than 30 minutes, or a regression needs a
  judgment call.
- Version tags are cut only by `node scripts/release.mjs <x.y.z>`.
- Roles, lifecycle, dispatch, sprint process, shepherd, agent control:
  handbook "Team & Workflow" and
  [plan/method/team-setup.md](plan/method/team-setup.md); checklists in
  `plan/method/`; memories in `.claude/memory/`.
