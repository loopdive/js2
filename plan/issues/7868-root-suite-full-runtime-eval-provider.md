---
id: 7868
title: "Root-suite CI builds only the refusal runtime-eval provider, so native-eval behaviour rows never run in CI"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: ci
goal: ir-full-coverage
sprint: current
related: [7864, 7860, 4242, 2928]
---

# #7868 — Give the root-suite shards the interpreter provider

## Problem

`.github/workflows/ci.yml` prepares `issue-tests-shard` and `quality`'s root-tests lane with
`node scripts/build-runtime-eval-provider.mjs --refusal-only`. Root tests that need a live provider therefore skip in
CI:
- the #7864 isolation rows in `tests/runtime-host-eval-isolation.test.ts` (8 of 11 skip);
- the QuickJS-backed rows in `es5-this-binding-quad` and `es5-standalone-runtime-eval-aot-errors`.

The real eval behaviour is checked only on machines where someone built the provider by hand.

Measured 2026-12-06: the full interpreter provider took 70 s to build locally with `npx tsx`, plus 3 s for the
refusal provider. Compiling it inside a vitest fork exhausts the 1 GB fork heap.

## Implementation Plan

- **Build once, share.** Build the full provider in one job: `node scripts/build-runtime-eval-provider.mjs` with
  `JS2WASM_EVAL_ENGINE=interpreter`. Upload its `.test262-cache/runtime-eval-provider-<key>.wasm` as an artifact.
  - The root-suite shards download it into `.test262-cache` before the gate runs.
  - The key includes a hash of `src/`, so a stale artifact is never read.
- **Avoid this alternative:** building per shard costs about 70 s × 12 shards.
- **Scope with the lead.** This changes CI, so post the plan on the coordination PR (#7526) first. Measure the job's
  added wall time against the shard medians recorded in #7860.
- **Do not change test semantics.** Rows keep `skipIf(!provider)`, so local runs without a build still skip.

Acceptance: a push run on main shows the #7864 behaviour rows passing, not skipped, in the shard report.
