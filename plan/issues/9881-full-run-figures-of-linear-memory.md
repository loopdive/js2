---
id: 9881
title: "The site shows a full test262 run when it ends, and errors on linear memory are read"
status: done
created: 2026-12-26
completed: 2026-12-26
assignee: ttraenkler/thread-602oj7
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9060, 9543, 9668, 9811]
---

# #9881 — The figures of a full test262 run

## Problem

Two faults, both found in the full run 52011363679 (main 611d14cef, ended 2026-12-26 22:39 UTC):

1. **Nobody published it.** The site refresh dispatches the full run with `GITHUB_TOKEN`, and GitHub starts no
   `workflow_run` for an event that this token caused. So the end of such a run never started the refresh or the deploy:
   of the last 300 refresh runs, none has `github-actions[bot]` as its actor. The results waited for the next merge, or
   for the schedule, which GitHub starts every 4 to 7 hours.
2. **39 tests failed on linear memory although the programs are right.** They expect an uncaught error of a given type.
   A thrown value leaves linear memory as an `i64`, so JavaScript has a bigint, and `readThrownValue` asked the module
   only about objects. The row then failed with the address as its error, such as `399432038000`. The module has had the
   reader since #9543.

## Implementation Plan

- `scripts/lib/wasm-exn-render.mjs`: one predicate, `moduleReads`, says which payloads the module has to explain. It
  replaces the two copies of the check in the readers and covers the bigint.
- `test262-sharded.yml`: a last job, `publish-full-measurement`, dispatches the refresh. A dispatch is the exception to
  the rule about `GITHUB_TOKEN`. It runs only in full runs on main that the token started, because the end of all others
  starts the refresh by itself.
- `scripts/test262-ir-site-refresh.mjs`: `awaitEnd` first waits until that run is completed. `decide` would answer
  "wait" for a run in flight, and the site publishes only completed runs.

Acceptance: a test for both kinds of payload with the same expectations; tests for the wait and for the two workflows;
no second reader and no second rule for what is due.

## Result

Local runs on main f7ac1f739 (2026-12-26), linear memory:

- The 41 tests that failed only on linear memory in run 52011363679 (compile errors and time limits aside): 39 pass.
- The other two are faults of the programs: `staging/sm/String/replace-math.js` stops with `unreachable` in an
  allocation of the RegExp replacement, and
  `intl402/Temporal/ZonedDateTime/prototype/toLocaleString/time-zone-canonicalized.js` answers Asia/Kolkata for
  Asia/Calcutta. Neither is part of this issue.
- Failures that had an address as their text now have the error's name and message, on both sides of the count.

The first full run that starts after the merge shows whether the pickup works.
