---
id: 9185
title: "The sample calls of the npm packages run once a day in CI, with wrong answers as their own number"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: ci
goal: npm-library-support
related: [8906, 8911, 9060]
---

# #9185 — The sample calls of the npm packages run once a day in CI, with wrong answers as their own number

## Problem

`scripts/npm-corpus/run.mts` compares 262 calls of 134 npm packages with Node, on the IR path. It runs only when someone
starts it, so nobody notices when a change on main breaks a package that worked. Its summary also counts a wrong answer like a
refusal or a trap. A user notices those two. A wrong answer goes unnoticed, so it is the number to bring to zero first.

## Implementation Plan

1. `summary.mts`: count wrong answers, and list the calls with a wrong answer that another run did not give
   (`newWrongAnswers`), next to `lostCalls`. Both share one walk over the calls.
2. `run.mts --compare` prints both lists and exits with 1 if either has a call.
3. `.github/workflows/npm-sample-calls.yml`: once a day on main, compared with the last green run, whose rows are kept as an
   artifact. It does not measure when neither compiler nor corpus changed since. It gates nothing.

Acceptance criteria:

- The summary has a line with the number of wrong answers and of packages that give one.
- A call that was right or refused and now gives a wrong answer turns the run red, and so does a lost call. The next run still
  compares with the last green one. `accept` on a run by hand takes a new reference.
- Quality: no copy of the comparison in the workflow; it calls `run.mts`.

## Result (2026-12-25)

All three steps are in. The first run on main has nothing to compare with and becomes the reference if it completes.
The figures of the website stay a reviewed commit (`--publish`).
