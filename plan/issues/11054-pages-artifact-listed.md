---
id: 11054
title: "The website deploy fails when GitHub lists the uploaded site on one server and not on the next"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci
goal: ci-hardening
related: [4217, 10203]
---

# The website deploy fails when GitHub lists the uploaded site on one server and not on the next

## Problem

`deploy-pages.yml` uploads the site, waits until the run lists it, then deploys. The wait ends with the first good answer.
In run 53222750062 (2027-01-02 00:35Z) that answer came after one second; `actions/deploy-pages` asked 1.4 seconds later,
got "Found 0 artifact(s)" and failed. Run 53198855938 (2027-01-01 21:10Z) failed the same way. Of the last 100 runs 57
passed, these 2 failed, the others were cancelled or skipped.

GitHub does not document the cause. The likely one: the two reads reach different servers, and one of them is behind.
`actions/deploy-pages` reads the list once and has no setting for it.

## Implementation Plan

- `.github/workflows/deploy-pages.yml`, step "Verify the Pages upload is listed": wait for five good answers in a row, two
  seconds apart. A missing or different answer starts the count again. After 20 reads the step fails as before.
- The deployment itself is still not repeated.

## Acceptance criteria

- `tests/issue-4217-refresh-redeploys-pages.test.ts` runs the step's script: an answer that disappears again starts the count
  again, a missing or wrong ID still fails.

## Result

Done as planned. A deploy of about nine minutes takes about ten seconds longer. This makes the failure less likely; only the
next weeks can show how much.
