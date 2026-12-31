---
id: 9954
title: "Read pending promise watches once per synchronous burst"
status: done
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [6982, 8932, 9352]
---

# Batch host reads without dropping guest checkpoints

The compiler review found quadratic polling after a burst of calls returning
unsettled promises. At 1a76c2391a6fe each call schedules another traversal of
the same list. Releasing a numbered handle range also maps the whole list on
every synchronous call. The native job ring can drain between polls.

## Implementation Plan

Use one pending list in src/runtime/value-bridge.ts. Track the highest
retained watch as entries are appended, and calculate the bound again
while reading each status. Count watches left open from the previous batch
to detect newly discovered watches in constant time. Keep their order.
Keep every guest job checkpoint and give a native drain queued after a poll
its own observation point. Let native-microtask-checkpoint.ts report when
it actually ran work, without copying its test into the value bridge.

## Results

A public IR export returning a permanently pending promise was invoked
64 times with distinct object inputs. WasmGC and Linear Memory each
went from 4,096 to 64 watch_done calls and from 128 to 65 release calls.
Both retained the same 512 handle slots. With 64 fulfilled promises both
versions read 64 statuses and retained zero slots. These are operation
counts, not elapsed times. Tested against the real bridge on both targets
and a controlled native microtask ring. The bridge, memory and new tests
passed 24/24, including rejection, nested watches and later settlement.
