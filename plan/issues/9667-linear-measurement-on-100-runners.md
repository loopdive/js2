---
id: 9667
title: "The linear memory measurement of test262 takes 100 runners, and one full measurement runs at a time"
status: done
created: 2026-12-26
completed: 2026-12-26
assignee: ttraenkler/session-failure-causes
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9211, 9061, 9668]
---

# #9667 — Linear memory measured on 100 runners

## Problem

The figures for linear memory on the website were 16 hours old on 2026-12-26. The run (#9211) uses 20 runners at a time
and takes three hours (run 51724643980: 04:28 to 07:34 UTC, 97 shards on its first page of jobs with 12.2 minutes
each). The project lead asked for 100 runners, as for WasmGC (2026-12-26).

## Implementation Plan

- `test262-sharded.yml`: a full measurement has one width, 100, whatever it compiles for.
- `scripts/test262-ir-site-refresh.mjs`: two full measurements at the same time would take the runners from each other
  and from the merge queue, which gets about 110 to 120 in total. So a lane that is due waits while another one
  measures. The end of a measurement starts this script again.

Acceptance: `scripts/test262-ir-site-refresh.test.mjs` and `scripts/test262-ir-pages-artifacts.test.mjs` pass; the plan
of a WasmGC measurement does not change.

## Result

240 shards of about 12 minutes on 100 runners take about 30 to 40 minutes instead of three hours (estimate). The step
after this one is a single run that measures both backends from one IR (#9668). It replaces the lanes of the refresh
script, and with them the rule that one waits for the other.
