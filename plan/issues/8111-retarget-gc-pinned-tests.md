---
id: 8111
title: "Retarget gc-pinned tests to standalone (slice 3b, part 1 of #8057)"
status: done
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-js-host-reject
priority: high
horizon: m
feasibility: medium
task_type: test
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8110, 8112, 8089]
---

# #8111 — Retarget gc-pinned tests to standalone

Part 1 of slice 3b of [#8057](./8057-remove-js-host-mode-from-main.md).
[#8110](./8110-reject-gc-target.md) makes `target: "gc"` a compile error;
this PR first moves the test files that can run without the JS host mode off
it, so they keep passing after #8110.

## Implementation Plan

Measured on main `dcec14cf` (2026-12-17, 4-core Node 22 box): 274 files under
`tests/` pass `target: "gc"` explicitly, and 235 more name a `"gc"` lane
(`["gc", "standalone"]` arrays, `run(src, "gc")` calls).

1. Mechanical: `target: "gc"` → `target: "standalone"`; drop `"gc"` from lane
   arrays that also name standalone or wasi; delete single-line `gc` lane
   assertions and `it` blocks that only exercise the gc lane (host bridge,
   host imports, "the JS environment keeps its answer" controls); Prepared
   tests that used `gc` for the WasmGC backend use `standalone`.
2. Run every changed file with #8110's compiler change applied, compare per
   case with main. Keep a file only if every case passes; otherwise restore
   main's version and leave it to [#8112](./8112-gc-pinned-tests-failing-follow-up.md).
3. `tests/fixtures/ir-closure-probes/*.mts` (hand-run probes): the `gc` and
   `gchost` lanes go (`gchost` already used the removed `host-assisted`
   spelling).

Acceptance: every changed root test file passes on its own (pre-push hook);
no `src/` change.

## Result

| | count |
|---|---|
| files changed | 264 (247 root/sub test files, 17 probe fixtures) |
| explicitly pinned files retargeted to standalone | 107 |
| lane files with the gc lane removed | 140 |
| `target: "gc"` pins removed | 168 |
| gc lane entries dropped from lane arrays | 175 |
| gc-only `it` blocks deleted | 57 |
| `it.fails` added | 0 |

Combined run (this PR + #8110's compiler change, 319 files): 256 pass every
case. The 63 that still fail were restored to main's version: 48 fail only
cases that fail on main already on this box (gc-lane rot since #8089, Node
22), 11 had cases newly broken by the retarget (e.g. the
`issue-3525-prepared-*` presentation tests, whose expectations are
gc-specific), 4 had no base record. Those and the 140
pinned files whose standalone run failed are #8112.

Scripts left alone (historical evidence or the JS-host-only test262.fyi
lane; after #8110 they fail with the `js-host-mode` message): the
`check-ir-retirement` manifest, the `issue-5807-*` observation scripts,
`r2-linked-parser-ab-collection-v2`, `measure/calendar-ir-runtime.mts`,
`run-test262-fyi` / `test262-fyi-cli` (their standalone runs fail on main
already), and the `tests/dogfood/*` npm-compat harnesses (they wire a JS
host import object; retargeting them is slice 5).
