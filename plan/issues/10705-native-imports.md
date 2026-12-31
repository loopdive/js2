---
id: 10705
title: Share small helper definitions across native compilation units
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [9375, 10666]
assignee: ttraenkler/codex-astra-native-imports
---

## Implementation Plan

A small record initializer can already exceed the current cross-unit
threshold once address calculations and store metadata are included.
Measure a bounded increase on complete programs. Keep the entry separate
and record the import decision once so dependency discovery and emission
agree even for cyclic calls. Check the effect on executable size and on
cached rebuilds alongside execution time.

## Verification

The boundary test failed before the change. It checks recursive
references across the entry boundary, data references, a function
one byte above the limit, and the entry itself. The focused run
passed 98 tests across 14 files including the native cache and
watch builds. Type checking, formatting and lint passed.

The larger module layout was unaffected. For the complete compiler
workload all four compilation units and the runtime source have
identical hashes with and without this change.

## Runtime and size

On an M5 Max, eight paired runs per workload with fresh processes and
alternating order produced the following results. Each workload used
one optimized build for all three targets. Only the native compilation
of the same linear module changed. All first and second results matched.
Other compiler jobs were active during these measurements.

| Workload | Median second call before / after (ms) | Median paired change | Faster | Executable size change |
| --- | ---: | ---: | ---: | ---: |
| Acorn | 172.5 / 166.5 | −3.81% | 5/8 | +5.37% |
| Marked | 327 / 317 | −2.61% | 7/8 | +4.07% |
| Lodash | 508 / 491 | −3.33% | 8/8 | +5.42% |
| React | 552.5 / 542.5 | −1.46% | 6/8 | +3.87% |
| Zod | 722.5 / 699.5 | −3.02% | 7/8 | +9.44% |

The additional code costs space. Second calls took less time in 33
of 40 pairs. Process CPU time fell in 35 of 40. These are execution
measurements only.
