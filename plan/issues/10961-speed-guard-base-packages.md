---
id: 10961
title: "The speed guard builds the base compiler from `src/` and the packages"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/claude-slim-down
sprint: current
priority: critical
horizon: s
feasibility: easy
reasoning_effort: max
task_type: bugfix
area: ci
goal: maintainability
related: [9322, 10787, 10820]
---

## Problem

Since PR 10664
([#10820](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10820-packages-frame),
on main 2027-01-01 11:22 UTC) the C and Rust front ends are packages under
`packages/`, and `src/compiler/python-kernels.ts` imports
`../../packages/frontend-c/src/…`.

The speed guard (#9322) and the compile time report (#10787) build the
compiler of the base commit from a copy of its sources. `unpackBase` in
`benchmarks/speed-guard/compilers.mjs` made that copy with
`git archive <base> src`. For every base that contains PR 10664 the copy lacks
`packages/`, and the bundle stops:

```
.tmp/speed-guard/base/src/compiler/python-kernels.ts:8:34: ERROR: Could not resolve "../../packages/frontend-c/src/code.js"
```

PR 10664 itself passed the queue, because its own base had no such import. Every
PR behind it that changes the compiler fails `quality-lane (speed)` and the
compile time report, so `quality` fails and the queue parks the PR. First seen:
PR 10639, merge queue run 53127413787, 2027-01-01 10:47 UTC (job
`quality-lane (speed, benchmarks/speed-guard)`), reported by the lane of that PR.

## Implementation Plan

- `unpackBase` archives `COMPILER_PATHS` (`scripts/lib/workspace-packages.mjs`:
  `src` and `packages`), the one list that the workflows and gates already use
  for "the compiler's sources". The links in `packages/node_modules` are part
  of the archive, so a package's name resolves inside the copy as in a
  checkout.
- `packages/` exists on main since 2026-11-11 (`packages/js2wasm`), so the
  archive also works for a base before PR 10664.
- Nothing else reads a base tree by `src/` alone (searched `scripts/`,
  `benchmarks/`, `.github/` for `git archive` and for a checkout of a base's
  `src`): the other readers of a base use a whole worktree.
- Test: `tests/issue-10961-base-compiler-sources.test.ts` bundles the compiler
  of `HEAD` as the guard does. A later PR that moves sources into a folder that
  `COMPILER_PATHS` does not name fails this test in its own queue run, instead
  of parking the PRs behind it.

Acceptance criteria:

1. `bundleCompilers(<a base with PR 10664>, out)` builds both bundles.
2. The speed guard runs end to end against such a base.
3. Code quality: one list of the compiler's folders, no second spelling of it
   in the guard.

## Result

2027-01-01, on main `438557b206`:

- Before: `bundleCompilers("HEAD", …)` fails with the four "Could not resolve"
  errors of the queue run. The new test is red on the old line with the same
  error.
- After: both bundles are built (base 24.3 MB, head 24.3 MB); the new test and
  the seven cases of `tests/issue-9322-speed-guard.test.ts` pass;
  `node benchmarks/speed-guard/run.mjs --base HEAD --only richards` ends with
  "identical 1", status 0.
- Not run locally: the compile time report (`npm run check:compile-time`), which
  calls the same `bundleCompilers`.
- Nothing to simplify in the touched module beyond the fix: it has 66 lines and
  one concern, and the fix replaces a spelled folder by the shared list.

PRs that the queue parked for this cause need their `hold` taken off by their
lane once this is on main; the list is on coordination PR 8775.
