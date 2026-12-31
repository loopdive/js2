---
id: 10690
title: "test262 in the queue: no type analysis the compiler throws away, and why 80 shards are not faster"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: ci
area: ci
goal: ci-hardening
related: [10335, 8880, 10369, 10689]
---

# A shorter test262 round in the queue

## Problem

Since #10335 the queue measures all numbered editions: 42,862 files, about 950 runner-minutes. In 25 measuring rounds
from 2026-12-29 to 12-31, `CI` was done after 11 minutes in the median and test262 after 28. So a round waits for
test262.

- **The last shards start late.** 100 shards share about 120 runners with the CI jobs of up to eight entries. In 76 runs
  a median of 71 shards started within a minute; the others waited for a runner and then took their 9 minutes.
- **A type analysis is thrown away.** `withWrittenForms` asks the checker with proven types what names mean, then
  changes the text and analyzes it again. In a CPU profile of 30 tests, that part takes 12 % of the time.

## Implementation Plan

- `chunks` 100 -> 80 in `scripts/test262-current-edition.json`. A replay of the 76 runs with their real runner starts
  gives, for the time from the first shard to the last result (median / mean, minutes):

  | shards | 60 | 70 | 80 | 90 | 100 | 120 | 150 | 200 |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | median | 21.1 | 18.8 | 17.6 | 18.9 | 20.2 | 19.3 | 18.2 | 19.0 |
  | mean | 23.3 | 21.4 | 20.2 | 20.7 | 21.7 | 23.0 | 25.6 | 28.1 |

  The real median of these runs was 19.9. 20 jobs less also save about 32 runner-minutes of setup.
- `src/test262/prepared-inlined-evals.ts` asks `ast.names` instead, the checker that exists for this ("what the names
  mean, before the program is analyzed for proven types") and that module linking already uses. Without a proven key the
  answer is the careful one.

## Acceptance criteria

- No test leaves the queue's selection, and no result changes.
- The next rounds finish test262 earlier than 28 minutes in the median. If not, set `chunks` back.

## Result

Local measurement on 2026-12-31, main `1448593fee` against this change, 4 workers, compiled Temporal library:

- 418 test262 files with eval, `Function`, accessors or classes: all pass on both; compile time 1,349 s -> 1,247 s
  (-7.5 %).
- 39 ordinary files after a warm-up, two runs each: 99.2 s and 99.2 s -> 95.1 s and 96.8 s of CPU (-3 %), same results.

## 80 shards measured, back to 100

All complete measuring runs of 2026-12-31, minutes from the creation of the shards to the end of the last one:

| shards | runs | median | mean | where the last shard started within 5 min |
| --- | --- | --- | --- | --- |
| 100 | 14 | 18.3 | 20.0 | 12.7, 14.0, 15.1, 16.1 |
| 80 | 7 | 20.0 | 21.9 | 16.4, 17.0, 17.0, 20.0 |

With free runners the longest shard decides, and it takes 15 to 17 minutes instead of 12 to 13. With busy runners both
are about the same. The replay was wrong: it took the runners a run got as fixed. So `chunks` is 100 again.
