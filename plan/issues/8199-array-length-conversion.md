---
id: 8199
title: "Run both observable conversions of an array length in the standalone realm"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: hard
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7777]
assignee: "ttraenkler/codex"
---

# Array length conversion

A verified standalone IR replay on 2026-12-20 at 4f145df7ef384
reproduced 15 ES5 and two ES2015 failures in array-define. The primitive
length conversion traps on object inputs. Assignment, defineProperty
and defineProperties all reach this operation.

## Implementation Plan

- Keep the entry after descriptor evaluation and the hasValue check.
  Do not convert an assignment until OrdinarySet permits the write.
- Convert the same original value twice with number hint. Apply ToUint32
  to the first result and compare it numerically with the second. Preserve
  abrupt completion, distinct method lookups, and positive zero.
- Reacquire the current length descriptor after both calls. A getter
  or method may mutate the array, change writability or grow the map.
- Reuse program dispatch for source methods and existing primitive
  unboxing. Keep unrepresented conversions explicit.
- Exercise the 17 original cases, differing first and second answers,
  an abrupt first or second conversion, descriptor changes during
  conversion and unaffected primitive length writes.

## Verification and limits

2026-12-20, verified standalone IR, original harness. The 17 failures
on 4f145df7ef384 were replayed with the fix on 25d0f10475df8 (the
intervening merge concerned Math). Twelve ES5 Object.defineProperty
and Object.defineProperties tests and one ES2015 Symbol.toPrimitive
assignment test passed. The other 111 controls passed (70 ES5,
36 ES2015, five untagged). This was a targeted run, 124/128 overall.

The four remaining cases need wrapper valueOf algorithms (Boolean and
Number), a source dispatcher in an assignment-only program, or the
Reflect.defineProperty rejection path. Realms without source dispatch
retain the previous runtime boundary for object lengths. The ordinary
primitive conversion path is unchanged.

Seven focused tests passed, including method replacement, a growing
property map, an unsigned first result differing from the second number,
abrupt completions, number hints and shrinking across writability changes.
