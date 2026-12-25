---
id: 8058
title: "Delete the retired JS-host CI jobs and their host-only scripts (slice 5 of #8057)"
status: done
completed: 2026-12-25
created: 2026-12-16
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ci
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [7551, 7537, 3451, 6706, 6786]
assignee: "ttraenkler/claude-js-host-ci"
---

# Delete the retired JS-host CI jobs and their host-only scripts

Slice 5 of [#8057](8057-remove-js-host-mode-from-main.md): the project lead
removed the JS host mode (`gc` target) from main on 2026-12-16; it is preserved
on branch `js-host-mode`. Host Test262 CI has been `if: false` / `HOST_RAN:
"false"` since 2026-10-12, so this slice deletes CI that can no longer run. It
changes no measured lane: the standalone legacy matrix, the IR measurement and
the IR current-edition queue gate are untouched.

## Implementation Plan

Measured on main `8705b0ba` (2026-12-16), workflows parsed with `yaml`:

| | workflows | jobs | workflow lines |
|---|---|---|---|
| before | 36 | 102 | 15,338 |
| after | 33 | 86 | 11,826 |

`test262-sharded.yml`: 23 → 17 jobs, 6,054 → 3,671 lines.

1. **Workflows.**
   - Delete `test262-canary.yml` (2 jobs, both `if: false`) and
     `test262-differential.yml` (7 jobs, all `if: false`).
   - Delete `cross-backend-parity.yml` (advisory, push-only host ↔ standalone
     parity; not required, nothing `needs:` it).
   - `test262-sharded.yml`: delete `test262-native-first`,
     `merge-native-first-report`, `test262-honest-audit`,
     `merge-honest-audit-report`, `test262-shard-mg` and `write-run-cache-bot`
     (all `if: false` or only reachable from one); the six `if: false` host /
     native-first provider steps in `temporal-provider`; the `changes` job's
     merge_group matrix step and `mg_shard_matrix` output (consumed only by
     `test262-shard-mg`); every `env.HOST_RAN == 'true'` step in `merge-report`
     (`HOST_RAN` was the constant `"false"`); and `regression-gate`'s 800 lines of
     host diff steps, leaving a green no-op that keeps publishing the required
     context `check for test262 regressions`.
   - `retry-test262-baseline.yml`: drop `js-host` from the retryable shard-name
     pattern.
   - `refresh-baseline.yml` has no host lane left (only the frozen host baseline
     preserve step that Pages still reads); unchanged.
2. **Required checks.** The six contexts keep their names and producers:
   `cheap gate (main-ancestor + lint)`, `merge shard reports`,
   `check for test262 regressions` (test262-sharded.yml / test262-pr-stub.yml),
   `quality`, `equivalence-gate` (ci.yml, untouched), `cla-check`. Every
   `needs:` list and `needs.X` / `steps.X` reference was checked against the
   remaining jobs and step ids by a parser script.
3. **Scripts** used only by deleted jobs or steps, with their unit tests:
   `write-run-cache.mjs`, `resolve-merge-base-baseline.mjs` (tests
   `issue-1081`, `issue-3467`), `baseline-clock-age.mjs` (`issue-3459-…`),
   `test262-signature-ledger.mjs` (`issue-5280-…`), `test262-canary-diff.ts`.
   Scripts still referenced elsewhere stay (`gen-test262-mg-matrix.mjs`,
   `check-test262-hard-errors.mjs`, `test262-linked-parity.mjs`,
   `diff-test262.ts`, `test262-edition-ratchet.ts --host-lane`, …).
4. **Tests** that pinned the deleted jobs are rewritten to pin their absence;
   `docs/ci-policy.md` and `benchmarks/runs/README.md` describe the new state.

## Follow-ups (not in this PR)

- Delete `scripts/gen-test262-mg-matrix.mjs` with `tests/issue-3431-mg-matrix.test.ts`
  and its entries in `test262-paths-match.sh`, `check-baseline-floor-staleness.mjs`,
  `set-merge-queue-config.sh` and `tests/test262-per-lane-gating.test.ts`.
- Remove the host-lane code: `test262-edition-ratchet.ts --host-lane` (+
  `tests/test262-edition-ratchet-host-lane.test.ts`), the host noise quarantine
  (`scripts/test262-host-noise-quarantine.json`, its readers in
  `diff-test262.ts`, `tests/issue-3426.test.ts`), the `changes` job's dead host
  verdict (`run_host`, `HOST=false`), and the host linked-harness branch in
  `tests/test262-shared.ts`.
- `tests/cross-backend-diff.test.ts` (host ↔ linear) belongs to the tests slice.
- `npm-compat-refresh.yml` still measures the js-host lane; it moves with the
  default-target flip.
- README / `docs/agent-handbook.md` / `.claude/memory` / CLAUDE.md
  "standalone only" rewrite.

## Result

Pending merge.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `59056d4d7f` (2026-12-16).
