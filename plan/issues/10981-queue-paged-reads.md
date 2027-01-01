---
id: 10981
title: "Read open pull requests in small pages after repeated queue timeouts"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [8465, 7551, 2560]
---

# Keep the queue's list read small

## Problem

The automatic sweep on 1627c93a7a18 failed in `openPrs` before it could examine a candidate.
GitHub returned HTTP 502 on the GraphQL request behind `gh pr list` in
[one run](https://github.com/loopdive/js2/actions/runs/53146864983/job/164576971329)
and [again](https://github.com/loopdive/js2/actions/runs/53147118840/job/164577892247).
A local query with the same decision fields read all 82 open PRs in four pages of 25, 25, 25 and 7.
The size of the original request is a possible cause. We cannot reproduce the runner's gateway failure on demand.

## Implementation Plan

- In `scripts/enqueue-green-prs.mjs`, reuse `connectionNodes` for `openPrs` with 25 PRs per page, newest first.
  Keep the existing default for the other connections. Keep all fields used by trust, priority, conflict and eligibility checks.
- Retry only failed list reads using `ghWithRetry`. A failed page must stop the sweep before it acts on any partial list.
  Leave the enqueue and label operations alone.
- Exercise 124 open PRs, a transient error on a later page, permanent failures, order, labels and author information in
  the enqueue tests. Compare the decision fields with the old list command read-only, without running a sweep.

## Result

The queue, association and open-PR reads now share one cursor loop. The open list replaces the separate 1,000-row cap
with 25-row requests. A transient failure retries only the current page after 2, 5 and 15 seconds. The sweep stops
on a permanent error, a partial response, an incomplete label list or a missing or repeated cursor. The separate author association read still supplies
the primary login. For its fallback the list preserves the CLI's `app/` prefix for bots.

- A read-only comparison on 2027-01-01 matched all 82 PRs in order, including all decision fields and the bot login of
  [PR 10700](https://github.com/loopdive/js2/pull/10700). One local pair took 4.54 s with the old command and 5.60 s
  for the four new requests. The extra requests trade some time for smaller responses. No sweep ran in this test.
- With Node 25.9.0, 245 tests passed in 11 focused suites, including the 124-PR fixture and a 502 on the second page.
  The tests check the actual GraphQL field selection and abort on a cursor cycle.
  An isolated home directory kept the local signing configuration out of the temporary Git fixture for 9584.
  A production workflow run after landing remains the check for recovery on GitHub Actions.
