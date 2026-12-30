---
id: 10649
title: Rank wide fields by observed own reads and preserve typed slots on computed writes
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: ir
goal: performance
related: [9685, 10523, 10647]
---

## Why

Source counts miss hot properties selected at runtime. Sampling only the
last two row positions also misses successful full shape searches. Training
must not change the meaning of an inherited accessor or turn a likely
property into proof of its representation.

## Implementation

- Set `fieldOrderProfile` to `{schema: "wasmgc-field-order-v1", layouts: [], wideFields: "instrument"}`
  for a training module. Run it and pass `collectWideFieldProfile(instance)`
  back as the field order profile on a fresh compile.
- Observe successful own reads from fixed slots, row hints and shape
  searches. The training export exposes bounded groups of counts. The
  steady build omits the counters. Profiling never enlarges the fixed
  slot budget. Eligibility, receiver and descriptor checks still apply.
- Share the existing slot lookup and typed store with the computed own
  data operation. Only a matching live own data row can use this path.
  Missing rows retain the original behavior, including inherited setters.
- Keep the existing static ordering for absent or invalid rankings. A
  training profile cannot establish that a numeric cell is permanent.

## Checks

Use the wide prototype, fixed field and expected numeric field suites
together. Exercise both targets, three recurring positions, missing names,
getter effects and an inherited setter with effectful key conversion.
Check that a mismatched write followed by a numeric write on the same
cell uses the side storage without converting the whole record, and that
a different receiver keeps its value. Re-run the untrained Octane and
Acorn controls. No throughput figure follows from a change in hit counts.

The prototype, fixed-field and numeric-field suites passed 54/54 on
Node 25.9.0. Training selects candidates only. The semantic tests cover
both backends, changes in the descriptor and a different receiver.
