---
id: 9438
title: "Land WASI commands, the web platform's classes and native programs together (train 2)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: infra
area: ci
language_feature: n/a
goal: maintainability
related: [9157, 9257, 9287, 9339, 9351, 9357, 9421]
---

# #9438 — Land WASI commands, the web platform's classes and native programs together (train 2)

## Problem

PRs 9162, 9243 and 9220 build on each other's neighbours and on the first web train (#9421): all of them say what the
IR path has of its host. One at a time they cost a conflict and a merge-queue round each.

## Implementation Plan

- Merge the heads unchanged on top of train 1, one merge commit each: 9162, 9243, 9220.
- One mechanism for each concern stays: one table of host services, one record of what a program does with the global
  object, one list of the program's own sources.
- Acceptance: the changed tests of every contained PR pass, and a sample of test262 gives the same verdicts as main.

## Result

| Merge | What met | How it was resolved |
| --- | --- | --- |
| 9162 | clock, wake-up call, page and text copies each patch the finished module | one table in `host-services.ts`; `embedderHostImport` answers all of an embedder's imports |
| 9162 | the bridge's calls: 9197 copies texts, 9162 runs jobs and timers | one table `RUNTIME_CALLS` in `bridge-calls.ts` |
| 9162 | timers and `TextDecoder` of js2 and of the page | js2's own, also in a program with a page |
| 9243 | `URL`, `Headers`, `Blob` of js2 and of the page (9189) | js2's own without a page; a program that has a page takes the page's, because the page's functions accept no others |
| 9243 | two rules for when a program names a library (main #9312, 9243) | both, as one `GlobalObjectUse` |
| 9220 | the command line's options | side by side |
