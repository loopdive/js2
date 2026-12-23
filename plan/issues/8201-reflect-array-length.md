---
id: 8201
title: "Return the Boolean result of Reflect.defineProperty on array length"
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
related: [8199, 8200, 7979]
assignee: "ttraenkler/codex"
---

# Reflect array length definitions

The last failure in a 17-file ArraySetLength replay aborts in the
ES2015 Reflect operation before it can read the descriptor. An ordinary
rejection must return false without swallowing exceptions from user code.

## Implementation Plan

- Prove the array brand and canonical length key before dispatch.
- Read the descriptor once and invoke the existing array definition with
  non-throwing rejection. Preserve the two observable number conversions.
- Check incompatible attributes against the live length descriptor before
  the throwing ordinary applier. Preserve partial deletion on failed shrink.
- Compare with Node on rejected and successful definitions, RangeError,
  getter exceptions and an abrupt second conversion. Replay all 128 controls.

## Verification

On 2026-12-21 the targeted standalone IR replay advanced from 127/128
to 128/128 on the #8286 code. All cases reached the test with verified IR.
The extra pass was define-own-prop-length-coercion-order.js (ES2015).
The focused Reflect, proxy, contract and manifest suites had 104 passes.
This is a targeted result, not a full edition score.

Only direct Reflect definitions on array length use this new path.
Other previously unsupported keys and proxy forwarding keep the previous
boundary. Descriptor getters, failed numeric conversions and user throws
are never caught as rejection.
