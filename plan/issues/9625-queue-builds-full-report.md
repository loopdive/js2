---
id: 9625
title: "The merge queue builds the report of a full test262 run"
status: done
completed: 2026-12-26
assignee: ttraenkler/session-failure-causes
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: xs
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: testing
goal: ir-full-coverage
sprint: current
related: [9509, 9521, 9620]
---

# #9625 — The merge queue builds the report of a full run

## Problem

`scripts/build-test262-report.mjs` ran only after a full measurement of main. Two changes of 2026-12-25 made rows that it
refuses (#9521: link errors, #9620: programs without a statement). Each cost a run of 200 shards, and the website kept
figures of 18:27 UTC for the whole evening. Rows of both kinds are in the editions that every queue run measures, such as
`test262/test/language/comments/S7.4_A4_T5.js`.

## Implementation Plan

The step "Build requested IR report including compiler failures" of `test262-sharded.yml` runs for edition runs too, in
place of a second step. An edition run writes the report outside its artifact, so the site never reads it as a full one.
A failure is a real one, not `[infra]`: the queue parks the PR. The builder hands the file name on to the check of the
rows, which #9620 made part of the message.

Accepted when the step passes on good rows and fails on refused ones with `SCOPE=edition`, in a checkout with only the
directories that job has.

## Result

I ran the step's own script in such a checkout with a good row, a failing one and a refused one: exit 0, then exit 1
with the file's name. It takes under a second there; over the 53,575 rows of a full run the builder took about a second. Test:
`scripts/test262-ir-pages-artifacts.test.mjs`.
