---
id: 9061
title: "A full IR test262 run reuses what the merge queue measured of the same commit"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [7551, 8864, 8913, 9060]
---

# #9061: a full IR test262 run reuses what the merge queue measured of the same commit

## Problem

The full IR measurement behind the website takes about 75 minutes: 1,414 runner-minutes on 20 runners (run 51537882920,
2026-12-24). About 262 of them measure ES5 to ES2015 again, although the merge queue measured exactly these tests on
exactly this commit. It stays at 20 runners also when the queue is empty.

## Implementation Plan

- `scripts/test262-edition-scope.ts`: the scope `rest` is every test that is not gated. `add-gated` completes a `rest` run
  with the queue's rows and refuses rows of another commit, corpus, engine or scope.
- `test262-sharded.yml`: the plan names the editions the shards run (`gated`, `rest` or all) and the queue run to reuse.
  With one, 84 shards measure the rest. Without one, or with other inputs, a full run measures everything as before.
- A full run takes 40 runners instead of 20 when no merge queue run is waiting or running. That leaves room for the 80
  shards of the next group.

## Acceptance criteria

- [x] A full measurement split into both halves and put together again is the same set of rows: 20,716 gated and
      28,019 others of 48,735 (artifact of run 51537882920, 2026-12-24).
- [x] Rows of another commit or of an incomplete scope are refused (`tests/issue-7551-ir-edition-scope.test.ts`).
- [ ] After landing: a full run with an idle queue takes about 30 minutes, with a busy one under 60 (estimate).

## Result

As planned.
