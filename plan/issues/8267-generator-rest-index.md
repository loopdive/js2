---
id: 8267
title: "Keep rest index keys representable in Prepared generators"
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
related: [8125, 8209]
assignee: "ttraenkler/codex"
---

# Array rest in suspended assignment targets

A generator assigning to `[...target[yield]]` builds an array after resuming.
The lowering produced an index string, read the iterator value, then
converted the index to the external reference required by the data property
helper. The generator cannot hold a string between helpers. Moving conversion
past the iterator read would also cross a potentially observable operation.

Convert the index to its existing external carrier immediately after producing
the string. Keep the step, value read, definition and increment in order.
The generator can now keep the reference between helpers. This requires
no new frame slots or changes to suspension, cleanup or refusal rules.

## Verification

- Compare early return and normal resumption with Node, including iterator
  reads, closure, collected length and indexed values.
- On 2026-12-21, using main `9321ba6ac148` and the same #8294 harness on
  both sides, 18 additional ES2015 tests passed on verified standalone IR
  in a 24-file selection of prior string frame failures. The remaining five
  ES2015 failures and one ES5 failure were unchanged.
