---
id: 10394
title: "Keep full Test262 website measurements complete when large staging tests exhaust a worker"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
task_type: ci
area: ci
goal: correctness
related: [3522, 8155, 8864, 9786, 10335]
assignee: "ttraenkler/codex"
---

## Problem

The [December 28 full measurement](https://github.com/loopdive/js2/actions/runs/52300542866/job/161747242400)
lost the verdict for `test/staging/sm/expressions/destructuring-array-default-function-nested.js`.
V8 reported two heap exhaustions. Shard 76 settled 111 of 112 callbacks. The completion check
correctly rejected the partial evidence and the website retained the previous measurement.

## Implementation Plan

- Replay the affected staging file with the compiler bundle and compiled realm library used by
  `scripts/test262-run-shard.sh`. Compare the current worker limit to a higher bound.
- In `.github/workflows/test262-sharded.yml`, give full website measurements enough memory
  for large generated programs. Preserve the merge queue, recheck and protected runner budgets.
- Test both scopes and retain the existing checks for missing rows. Every registered file must
  produce a verdict or an explicit exclusion before the run can publish.

## Result

The [next complete run](https://github.com/loopdive/js2/actions/runs/52305663134) still recorded
worker aborts after retry for that file and `destructuring-array-default-class.js`. Both files
belong to staging, outside the 48,621 official tests.

Full runs now allow 2 GiB of old space per compiler worker. On a busy local machine the
300-second callback limit also lost one of the two verdicts with that heap. The new
660-second limit covers the initial compile and the default pool's four serialized retries,
plus 60 seconds of margin. Each compile still has 120 seconds. The merge queue, recheck and
protected runner keep their existing limits.

- Replayed both staging files together with the IR bundle, compiled realm library and two
  workers. Both passed on their first attempt. The shard validator counted two registered
  files, two verdicts and zero exclusions.
- 94 tests passed for measurement selection, artifact publication and refresh. Another 24
  passed for shard completeness, PR gating and the protected lane.
