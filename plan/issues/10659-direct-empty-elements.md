---
id: 10659
title: Share empty array storage for reads with a known receiver
status: done
completed: 2026-12-30
sprint: current
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10556, 10649]
---

## Implementation Plan

A trace of 57 TypeScript transpiles counted 18,336 zero lengths among
21,297 entries into ArrayCreate. This is an opportunity count only.
On the full checker the historical experiment 443 reduced the native file
by 32,976 bytes relative to 437. Its paired interval included parity.

In fused-property-read.ts pass the module after receiver lowering through
the same shareEmptyElements step on the direct and fused routes. Keep the
existing storage matcher and the array layout checks. Share only the
initial zero-length sequence. Each array must have its own identity,
length descriptor and subsequent elements.

Exercise both backends in issue-10353-wide-prototype-reads.test.ts with
the fused reader absent. Compare results with Node, check the specialized
constructor actually runs and verify the combined field-training stack.

## Verification

On 53dd2b0e399 the two new cases both ran the specialized constructor
zero times. With this change both backends match Node, stay off the
fused reader and call the specialized constructor at least twice.
The array push and shared property read suites passed all 28 cases.
The same patch on the combined heads of #10383 through #10389 and
#10392 through #10394 passed eight focused field and array cases.
The checker result above is historical. No new end-to-end speed claim.
