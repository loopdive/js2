---
id: 10289
title: Keep checking frozen compiler data beyond the capacity of one Set
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: compiler
goal: npm-library-support
related: [7354, 7704, 10288]
---

## Reproduction

The jsdom resource dispatcher compiles in production mode. With the Prepared
self-checks enabled by Vitest, firstMutablePart throws "Set maximum size
exceeded" while walking a frozen root after 452 seconds on Node 25.9.0.
The worker reports no module for all seven callbacks.

## Implementation Plan

Keep firstMutablePart in src/shared/contracts/settled-verdict.ts as the only
walk. Rotate the visited Set before the engine limit and continue consulting
all earlier sets. Do not retain any data between checks or skip any subtrees.
Ordinary graphs should allocate one Set and no collection of segments.
Keep the same traversal order and avoid allocating callbacks for lookups.

## Verification

tests/issue-10289-segment-frozen-walk.test.ts exercises the same rollover
with two entries per segment. Cross segment boundaries with a shared child
and a back edge, check each identity once and preserve the first failing
path. Check the fully frozen graph again and keep accessors unevaluated.
Run the settled-checks and deeply-frozen tests with validation enabled.
