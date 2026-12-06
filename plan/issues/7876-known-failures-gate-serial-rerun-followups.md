---
id: 7876
title: "known-failures-gate serial re-run: three follow-ups from the #7860 review"
status: ready
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ci
goal: ir-full-coverage
depends_on: []
# 2026-12-06: needs #7860 (PR #7904) on main first; the symbols cited below land with it. Promote to depends_on then.
related: [7860]
---

# #7876 — Serial re-run follow-ups (#7860 review, Low)

#7860 (PR #7904, released at `84abc9b0`) runs serial re-runs one file per vitest invocation, with a 3-minute cap
(`KNOWN_FAILURES_SERIAL_FILE_TIMEOUT_SEC`). Its delta review (comment 7458543421) left three Low findings. They were
held so the dispatch evidence stayed on the released head.

## Implementation Plan

All in `scripts/known-failures-gate.mjs` `runFiles`, and the test in
`tests/issue-7860-known-failures-incomplete-shard.test.ts`:

1. **A broken runner shouldn't drain the shard.** When an invocation times out and vitest started no file at all
   (`r.timedOut && r.started.size === 0`), stop the serial loop. The remaining files stay unscored, so the run fails.
   Today every remaining file costs the full cap until the deadline; on the confirm path that is up to about
   50 × 3 minutes.
2. **Read the cap once.** Read `serialFileTimeoutMs()` once per `runFiles` call, next to `batch`, `heap` and
   `rerunHeap`, instead of twice per file.
3. **Widen the test's cap.** The real-vitest row's 8-second cap also covers the passing `ok.test.js`. Widen it to
   about 20 seconds so a slow vitest start on a loaded machine cannot fail the row. It still finishes well under
   the row's 120-second limit.

Acceptance: the existing gate tests stay green; item 1 gets a row in which a fake `vitestOnce` starts nothing and
times out.
