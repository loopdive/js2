---
id: 8214
title: "Prove fresh object assignments in top-level literal eval"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 7980, 8135]
assignee: "ttraenkler/codex"
---

# Direct eval with an object environment

A separately compiled eval cannot generally store a caller binding. In the
remaining ES5 with cases the left reference resolves on an object literal
created before any user code runs. The global eval must also be original.

## Implementation Plan

- Keep the proof in the IR eval directory. Recognize one discarded, direct
  top-level call after inert initialization on a fresh Script realm. Require
  a single startup script and a single eval unit.
- Reuse the script early-error and binding checks, realm key exclusions and
  existing object environment lowering. Limit the exception to an own data
  field on the receiver, including a delete of another own field. Do not
  add a second implementation of assignment or deletion.
- Keep the frontend and JS-environment discovery unchanged. Reject dynamic
  initialization, capturing closures, missing fields and computed keys
  before selecting the text.

## Validation

Compare writes, deletions and function values with Node. Check that replacing
eval, getters, unscopables, alias effects and missing fields prevent the proof.
Replay the twelve ES5 files and the entire with group alongside the other
queued fixes. Report frontend negatives separately.
