---
id: 9739
title: "The second stage of an npm refresh can land"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: ci
area: ci
goal: dev-velocity
related: [4130, 8913]
---

# #9739: the second stage of an npm refresh can land

## Problem

An npm-compat refresh publishes twice, after its fast and after its slow packages. The second time often brings
react-dom alone, which has no speed figures: then the history gets no run (#9608) and only the report changes. PR 9498
was such a refresh. `check-npm-compat-promotion.mjs` refused it twice: it required a changed history, and a history run
with the report's own time stamp. PR 9499 removed the first of the two.

## Implementation Plan

- `scripts/check-npm-compat-promotion.mjs`: only the report and its public copy have to change. That every file equals
  its copy, and that the contents are valid, is checked on the files themselves as before.
- A report may be newer than the newest history run only if no package with a speed was measured since.
- Acceptance: `tests/issue-4130-npm-compat-promotion-fast-path.test.ts`; the artifacts of PR 9498 are accepted.
- Code quality: the first entry of the existing list of pairs replaces a filter.
