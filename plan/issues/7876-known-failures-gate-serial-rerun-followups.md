---
id: 7876
title: "known-failures-gate serial re-run: three follow-ups from the #7860 review"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ci
goal: ir-full-coverage
depends_on: [7860]
related: [7860]
---

# #7876 — Serial re-run follow-ups (#7860 review, Low)

#7860 (PR #7904, merged 2026-12-06) runs serial re-runs one file per vitest invocation, with a 3-minute cap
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

## Result

Done as planned, in `scripts/known-failures-gate.mjs` `runFiles`:

1. **A broken runner stops the serial loop.** When a serial invocation times out and vitest started no file, the gate
   logs `a serial re-run started nothing in <cap> s; stopping, <n> file(s) left unscored` and breaks. The remaining
   files stay absent from the report, so the run fails. Before, each of them cost the full cap until the deadline.
2. **The cap is read once,** as `fileTimeoutMs` next to `batch`, `heap` and `rerunHeap`.
3. **The hang row's cap is 20 s** (was 8 s). The row takes about 21 s, well inside its 120 s limit.

**Test.** The new row in `tests/issue-7860-known-failures-incomplete-shard.test.ts` uses a real broken runner instead of
a fake `vitestOnce`, which is not injectable: a vitest `globalSetup` that never returns, so vitest starts no file and
every invocation hits the cap. With a 6 s cap and 3 files, the row asserts that:
- there are no results;
- the stop is logged;
- the call returns in under 2 caps (about 6 s measured), not 3.

It fails on main's `known-failures-gate.mjs`.

**Verification:**
- `tests/issue-7860-known-failures-incomplete-shard.test.ts` passes 10/10.
- `tests/issue-7014.test.ts` and `tests/issue-7014-integrity.test.ts` pass 33/33, and `tests/known-failures-gate.test.ts`
  passes.
- No `src/` change, so there is no byte impact.

