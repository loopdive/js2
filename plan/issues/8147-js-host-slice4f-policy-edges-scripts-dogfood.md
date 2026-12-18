---
id: 8147
title: "Remove the gc policy edges, script lanes, dogfood host lane and host-only test rows (slice 4f of #8057)"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
assignee: ttraenkler/claude-s4f
priority: high
horizon: m
feasibility: medium
task_type: refactor
area: compiler, tests, scripts
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8146]
related: [8215]
---

# #8147 — gc policy edges, script lanes and the dogfood host lane are gone

Row F of slice 4 of [#8057](./8057-remove-js-host-mode-from-main.md). After
#8110 and #8146 no compile can produce the JavaScript-environment profile, so
the code that still branched on it is dead. The scripts and dogfood lanes that
still default to or list `gc` cannot run.

## Implementation Plan

- **src policy edges**:
  - `capability-registry.ts`: drop the `js-host` providers of clock, randomness and timers, and the js-host-only `console` and `module-loader` capabilities.
  - `dom-capability-contract.ts`: a named DOM contract always needs the exact adapter. Drop the dead `targetProfile` parameter.
  - `adapter-manifest.ts`: coherence accepts only linear, wasi and standalone. Any accelerator is incoherent.
  - `linked-provider-runtime.ts` / `runtime.ts`: drop the host-mirror loop (`noHostMirror` was always true) and the now-dead `wrapLinkedProviderValue`.
  - `package-linker.ts`, `resolve.ts`, `cjs-rewrite.ts`, `compiler.ts`: fold the `target === "gc"` arms, including the multi-file timer-shim phase, which always ran with `host: false`.
- **Scripts**: `run-test262-fyi.{mjs,sh}`, `test262-fyi-cli.mjs`, `refresh-slow-tests.mjs`, `detect-vacuity.ts`, `check-ir-retirement.ts` (plus its fixture manifest), `prove-emit-identity.mjs`, `measure-legacy-reach.mjs`, `check-standalone-ir-cutover.mjs`, `prewarm-temporal-provider.mjs`, `test262-import-object.mjs`, `test262-compiler-path.mjs`, `compiler-pool.ts`.
  - Each defaults to standalone.
  - An explicit `gc` throws `jsHostModeRemovedError` from `src/target-profile.ts`.
  - Artifact paths are not renamed.
- **Dogfood**:
  - `upstream-standalone-lane.mjs`: `upstreamTarget()` defaults to standalone and rejects `gc`/`js-host`.
  - The host instantiate/run arms in `upstream-suite-compile-worker.mjs`, `upstream-suite-runner.mjs`, `react-upstream-suite.mjs` and `uuid-upstream-suite.mjs` are deleted.
- **Tests**:
  - Every root test that still compiled `target: "gc"` is moved to standalone where the behaviour is live there.
  - Host-only cases are deleted.
  - The three #8215 pins (3521 at :122, 3526 at :322 and :336) are resolved:
    - 3521: the runtime oracle now runs in-module on standalone;
    - 3526: the host end-to-end rows are deleted.
- **Code-quality criterion**: no dead parameter, arm or export is left behind (`check:dead-exports` green), and src LOC goes down.

## Result

- LOC (`git diff --stat`):
  - src: 10 files, +31/−121;
  - scripts: 13 files, +76/−85;
  - tests: 25 files, +410/−1568.
- Deleted host-only test file: `issue-2693-host-delegated-select`.
- Retargeted `issue-5367-await-promise-all-inline` to standalone (review finding 3).
  - Controls p1 and p2 pass.
  - The other six rows are red on standalone, measured 2026-12-18. They are pinned `it.fails` against [#8152](./8152-standalone-await-promise-all-stranding.md). Main ran this file only on the JS host lane, so these gaps are newly exposed, not regressions.
- Pre-existing reds, measured on the base branch 2026-12-18 and pinned `it.fails` with a dated comment:
  - 3518: the C fresh-process replay;
  - 3529: the two module-global Invariant rows;
  - 4577: the ambient forgery row;
  - 6931: the legacy-path row;
  - 7361: the void-0 `as any` IR-path row.
- Tests run:
  - All changed root tests pass: 1004, 3510, 3518, 3521, 3526, 3529, 3599, 4398, 4577, 5267, 6931, 7106, 7361, 7375 and check-standalone-ir-cutover.
  - `tests/dogfood/upstream-standalone-lane.test.ts`: 3/3 pass.
  - `tests/dogfood/upstream-suite-runner.test.ts`: 23/24 pass. The Jest fake-timers row is red on base too.
- Related tests run: dom-capability-adapter, 4577 DOM, 3613 vacuity, 4396, 8110, 5383 temporal provider, 6479, 7143 and `scripts/test262-compiler-path.test.mjs` pass. The linked-provider tests (3451, 4162, 6492, 6723) fail the same way on base, because the test262 submodule is not checked out in this environment.

## Left undone

- `scripts/build-pages.js` still lists the host IR artifacts. Nothing produces them any more, but removing them needs website changes.
- `issue-3496` and `issue-3506` still name gc. Both need the `test262-fyi/data` submodule and are red here for environment reasons.
- `issue-3525` prepared finalization descriptors is the IR presentation host path, so it belongs to row C.
- `run-test262-vitest.sh`, `test262-lane.mjs`, `build-test262-report` and the 5807 scripts still name `gc`, as the artifact prefix `test262`.
- The standalone `await Promise.all` gaps that the 5367 retarget exposed are tracked in #8152.
- `src/capability-registry.ts` still classifies an `env` import as `"js-host"` (line 251), and `CapabilityProviderId` still names it. Row G narrows those types.
- `scripts/legacy-reach-baseline.json` still holds gc data, because main is its sole writer.
