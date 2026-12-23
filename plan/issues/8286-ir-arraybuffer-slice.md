---
id: 8286
title: "Implement ArrayBuffer.prototype.slice in standalone Prepared IR"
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
related: [7932, 8168, 8108]
assignee: "ttraenkler/codex"
---

# ArrayBuffer.prototype.slice

The buffer prototype listed slice as unmodelled. Its property lookup trapped before any argument conversion or species resolution. Expose a native method of length two and retain its identity when read as a value. Append the selector so previous assignments are stable.

Check the receiver and attachment before coercing bounds. Capture the original byte length, run start and end conversions in order, and resolve the species using the same operation as Promise with the appropriate default constructor. Validate a user constructor's result, recheck source attachment, and copy into independent storage. This uses the existing fixed-length buffer model.

## Validation

2026-12-21, main 5c4eaaf2ff97, Test262 b363f29d3c43. Matched all 80 ES2015 ArrayBuffer files on standalone IR. Passes rise from 39 to 70. All 31 slice files pass with verified IR execution, with no change in other verdicts. Ten non-slice cases remain open. No Test262 or harness changes.

Check saved method calls, independent bytes, custom species and detachment against Node. Keep the unmodelled member control using maxByteLength. The realm inventory also lacked the existing Symbol registry functions, Array.prototype.toLocaleString and the TypedArray tag accessor. Include them in the exact ordered check.
