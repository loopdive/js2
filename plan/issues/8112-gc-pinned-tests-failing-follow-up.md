---
id: 8112
title: "Test files still pinned to the removed gc target (follow-up of #8111)"
status: done
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-8112-retarget
priority: medium
horizon: l
feasibility: medium
task_type: test
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8110, 8111, 8116, 8117]
---

# #8112 — Test files still pinned to the removed gc target

After [#8111](./8111-retarget-gc-pinned-tests.md), about 200 test files still
compiled with `target: "gc"` or ran a `"gc"` lane. [#8110](./8110-reject-gc-target.md)
makes that a compile error naming branch `js-host-mode`, so #8110 cannot land
until these files no longer depend on the gc target.

## Implementation Plan

Measure first, on the 4-core box under Node 25 (the CI version):

- **R**: the 201 listed files plus 159 other `tests/` files that name `"gc"`,
  `hostAccelerators` or `allowFs`, run with #8110's `src/` applied
  (branch `claude/8110-reject-gc-target`, `e8548c44`).
- **B**: every file that fails in R, run on main `dcec14cf` + #8111
  (`2e422ad4`), per case, to tell a case that broke from one that already
  failed.

Then, per case:

- language semantics → retarget to standalone (`target: "standalone"`, the
  `"gc"` lane dropped from lane tables); where a string result crossed the JS
  boundary unreadably, move the file to `tests/equivalence/standalone-helpers.ts`
  (text bridge) instead of `./equivalence/helpers.ts`;
- host-only (host imports, value bridge, node builtins through the host, gc
  lane controls, JS-environment target profiles) → delete the case or file;
- a gc-specific expectation for a feature standalone has → rewrite it;
- still failing on standalone → `it.fails`, with a one-line note naming the
  tracking issue: [#8116](./8116-standalone-gaps-from-gc-test-retarget.md) when
  the case passed on gc on main, [#8117](./8117-root-tests-already-failing-before-gc-removal.md)
  when it already failed on main. Table rows where only some rows fail go
  through `tests/helpers/known-failures.ts` (`eachWithKnownFailures`), so the
  passing rows keep running as ordinary tests.

Acceptance: every changed file passes in isolation with #8110's `src/`, and
with this branch's own `src/` (the pre-push hook); no test still passes
`target: "gc"`.

## Result

Measured 2026-12-17, Node 25.9.0.

**Node 22 vs 25.** The failures #8110 reported "on main on this box" are not
a Node 22 artifact: under Node 25, B fails 617 cases in 197 files on main
`dcec14cf` + #8111. Most are stale expectations (e.g. a test expecting the
default target to be `gc` since #8089 made it standalone) and real gaps; a few
are environment-only (the `test262-fyi/data` submodule missing, a worker that
does not start).

**R (with #8110):** 845 cases fail with the `js-host-mode` error in 154 files,
plus 3 more in 3 files whose message the first match missed
(`issue-4759-module-namespace`, `issue-6676-…`, `dogfood/upstream-standalone-lane`).
297 other failing cases in 47 files fail the same way on main (B) and are not
touched here.

| change | count |
|---|---|
| files retargeted to standalone (gc pins and gc lanes removed) | 146 |
| of these, moved to the standalone text-bridge helpers | 7 |
| files deleted (host-only) | 11 |
| cases or rows deleted (host-only) | about 35 |
| expectations rewritten for standalone | 5 files (`issue-3074`, `issue-5383`, `issue-6676`, `issue-3540`, `issue-7144`) |
| `it.fails`, passed on gc, fails on standalone ([#8116](./8116-standalone-gaps-from-gc-test-retarget.md)) | 85 cases, 25 files |
| `it.fails`, already failed on main ([#8117](./8117-root-tests-already-failing-before-gc-removal.md)) | 393 cases, 110 files |

Deleted files:

- `tests/async-frame-host-throw-rejects.test.ts`
- `tests/class-vararg-bridge-export.test.ts`
- `tests/issue-1058-host-builtin-function-value.test.ts`
- `tests/issue-4616-node-builtin-named-value-import.test.ts`
- `tests/issue-5321-namespace-host-reexport.test.ts`
- `tests/issue-5342-object-literal-host-builtin-property.test.ts`
- `tests/issue-6425-node-lane-textencoder-construct.test.ts`
- `tests/issue-6438-raw-exports-struct-decode.test.ts`
- `tests/issue-6450-node-builtin-named-call.test.ts`
- `tests/issue-6884-class-bridge-arg-unwrap.test.ts`
- `tests/issue-6885-host-heterogeneous-array-literal.test.ts`

Deleted cases (host-only): the gc/host rows of `issue-3214` (host strings
mode), `issue-3518` (host Promise frame), `issue-3526` (gc census cells),
`issue-3540` (host accessor bridge, host closure), `issue-3521` (host string
providers), `issue-4396` (JS-environment profiles), `issue-4590`/`issue-4591`
(default GC lane), `issue-5383` (gc control), `issue-6421` (host lane),
`issue-6422` (host typed array), `issue-7144`/`issue-7354-h` (gc lane rows),
`dogfood/upstream-standalone-lane` (JS-host lane byte identity).

Verification: the 146 changed files, run with #8110's `src/`: 2,145 passed
(it.fails counted as passed), 0 failed.

## Left for later

- `tests/dogfood/*.mjs` harnesses (npm-compat, eslint, uuid, upstream suites)
  still default to a `gc` lane; no PR test suite runs them, so they are not
  changed here.
- `scripts/issue-5807-*.test.mjs` pass `TEST262_TARGET: "gc"`; CI does not
  run them.
- Retargeted files keep some dead `target === "gc"` branches and
  `"standalone" | "wasi"` lane tables with one entry; a cleanup can fold them.
