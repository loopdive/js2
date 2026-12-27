---
id: 9914
title: "The speed check measures Splay with its garbage collection, so luck no longer decides"
status: done
created: 2026-12-27
completed: 2026-12-27
assignee: ttraenkler/thread-602oj7
priority: high
feasibility: easy
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9322, 9748]
---

# #9914 — False alarms of the speed check on Splay

## Problem

The merge queue threw out PR 9589 on 2026-12-27 for "splay 0.326 ms, 0.743 ms, 2.28 times as long". Timed alone in 24
processes each, its build and that of main are equally fast. One and the same build jumps between about 0.47 and
0.82 ms per run.

The jumps come from the length of a sample. `time.mjs` lets a call last 40 ms and keeps the fastest of 12. Splay keeps
a big tree alive, so each collection of its young objects takes about 25 ms (`node --trace-gc`, Node 25.9). A call then
takes 0.47, 0.76, 1.07 or 1.4 ms per run, for zero to three collections in it. The fastest call was one without any, and
whether a process had such a call was luck. It also means that slower allocation or collection could go unnoticed.

Node 22 does not show it, only the Node 25 of the queue.

## Implementation Plan

- `benchmarks/speed-guard/time.mjs`: 6 calls of at least 200 ms instead of 12 of 40 ms, so that each contains several
  collections. Nothing else changes: the rounds, the limit of 1.25 and the verdict stay as they are.
- Not taken: one process per build with more rounds. The fastest call would still be one without a collection. More
  rounds only make that more likely, and hide the cost of collection for good.

Acceptance: an unchanged Splay passes, a build that is slower on purpose is stopped, the lane stays far below the
longest one.

## Result

Measured on one machine with Node 25.9 and the Splay build of main d07391e1f (2026-12-27). The slowed build does extra
comparisons in every step of `splay_` and takes 1.47 times as long. The shares are from 20,000 draws of the measured
rounds, judged by `measureRounds` and `judge`:

| Calls | Unchanged build, 26 rounds: head to base | Stopped | Slowed build, 20 rounds: head to base | Stopped |
| --- | --- | --- | --- | --- |
| 12 of 40 ms | 0.58 to 1.53 | 8 % | 0.85 to 2.76 | 65 % |
| 6 of 200 ms | 0.85 to 1.09 | 0 % | 1.30 to 1.54 | 100 % |

The other seven programs come out as before: two equal builds differ by at most 4 % within a round. A round takes about
3.5 s longer, so the lane takes about a minute more where all eight programs changed.
