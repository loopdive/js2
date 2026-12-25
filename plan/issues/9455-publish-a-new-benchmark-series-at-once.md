---
id: 9455
title: "A new benchmark series is published with the first run that measured it"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: performance
related: [9435]
---

# #9455: a new benchmark series is published with the first run that measured it

## Problem

Run 51798502719 on main measured Octane and all cold times (#9435) and passed. It did not publish: the push gate
(`scripts/main-push-queue-gate.mjs`) defers while the merge queue is busy and the published set is younger than six
hours. The set on main was from 12:22Z, so the website would say "not measured yet" until about 18:22Z.

## Implementation Plan

- `benchmark-lifecycle.mjs published-at --root <checkout>` prints when the published set was measured, and nothing when
  the set lacks one of the canonical files. It replaces the inline script in `benchmark-refresh.yml`.
- The gate already lets a push through when the age is unknown. A set is complete after that push, so this costs one
  rebuild of the queue for each new series, not one for each run.

## Result

`published-at` prints nothing on main today (`octane.json` is missing) and the time of the manifest once it is there.
