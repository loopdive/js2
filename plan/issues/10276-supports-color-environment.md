---
id: 10276
title: "Give supports-color the same terminal environment in both npm compatibility lanes"
status: done
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
reasoning_effort: medium
feasibility: medium
task_type: implementation
area: benchmarks
goal: npm-library-support
related: [10244]
sprint: current
---

## Reproduction

The supports-color check from run 52206608056 compares a Node process
inside GitHub Actions with a private standalone process. The package
reads the environment even when flag sniffing is disabled.

## Implementation Plan

- Define a terminal fixture in tests/dogfood/popular/operations.mjs.
  Keep all three existing samples and the public createSupportsColor call.
- In tests/dogfood/npm-compat-perf-specs.mjs and
  scripts/generate-npm-compat-report.mjs install the same profile for the
  generated driver and the Node oracle outside the measured operation.
  Restore the native environment on completion or error.
- Check ambient and controlled results, restoration, and negative controls
  in tests/issue-10276-supports-color-environment.test.ts. Run both lanes
  against the pinned supports-color 11.0.0 entry.

## Verification

The CI partial (run 52206608056, artifact 18017474667) and a local
Node 25.9.0 run on ba8f8b59860ebc both gave 0 from Wasm and 3 from Node
on the TTY input. Both non-TTY inputs matched at 0. The initial dynamic
checksum of 0 hid this difference, but the per-sample check caught it.

With the fixture, the two real Prepared standalone lanes both measured
successfully with TERM=dumb, FORCE_COLOR=0, TF_BUILD=1 and AGENT_NAME=host
in the parent. The static checksum was 3 in each runtime. Dynamic
comparisons were [3, 0, 0] in each. The native oracle and generated JS
drivers also produced [2, 0, 0] for a non-CI xterm-256color control.

Use `DOGFOOD_SUPPORTS_COLOR=1` for the published-package integration
test. Reproduce both lanes with Node and `--import tsx` followed by
`scripts/generate-npm-compat-report.mjs --perf-only --only supports-color --no-write --partial-output .tmp/supports-color.json`.
No report artifacts or dependency versions change.
