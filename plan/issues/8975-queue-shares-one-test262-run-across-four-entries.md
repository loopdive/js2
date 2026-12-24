---
id: 8975
title: "Up to four queue entries share one test262 run"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: ci
area: ci
goal: dev-velocity
related: [8474, 8819, 8956, 8967]
---

# #8975: up to four queue entries share one test262 run

## Problem

Only the first two queue entries can share a test262 run (#8474, #8956). A full run takes 14 to 17 minutes since the
queue gates ES2015 (runs of 2026-12-24, 08:15Z to 08:59Z), so the queue lands about eight PRs an hour. At a build depth of
four, entries 3 and 4 would each still measure for themselves: four full groups ask for about 244 of 120 runners, one
shared group of four for about 100 (61 per full group, 48 of them shards).

## Implementation Plan

One rule instead of one per position (`scripts/lib/queue-share.mjs`):

- An entry contains every entry ahead of it, so a run on the last one covers them all, and HEADGREEN lands them together.
- Of the entries no run covers yet, the last one measures and the others defer to it.
- An entry behind a covering run waits (at most 20 minutes, on one runner) and shares the next run. As before (#8956),
  the second of only two entries measures at once, because nobody would share with it later.
- When the covering run fails, the last deferred entry left measures. That lands the entries ahead of it too.
- A run is described by one of five states (`covers`, `undecided`, `deferred`, `red`, `absent`), and planning and
  recovery both decide on them. This replaces the separate pair checks `successor`, `selectTip` and `shouldResume`.

The rules are pure and live in their own module; `scripts/queue-test262-batch.mjs` keeps the GitHub calls. A waiting
entry polls once a minute instead of twice, because up to three can wait on the repository's one API budget.

The number of entries is the ruleset's `max_entries_to_build`. **Raising it to 4 is the owner's step, after this is on
main.** At 2 the behaviour is that of #8956.

## Result

The test plays the queue minute by minute with these rules and a 15-minute run (a model, not a measurement):

- Eight PRs need two runs at depth 4 and four at depth 2.
- With one guilty PR among eight, the other seven land in at most four runs.
- Twenty PRs that arrive one by one, 1 to 16 minutes apart, all land, and at most two runs are active at once.

## Acceptance criteria

- `scripts/queue-test262-batch.test.mjs` holds the points above, for depths 2, 3 and 4.
- After the depth is 4: a full queue lands its four entries with one test262 run.
