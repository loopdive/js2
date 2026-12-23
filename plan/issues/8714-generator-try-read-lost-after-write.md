---
id: 8714
title: "A generator loses a value it read inside a `try` when the variable is written afterwards"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8137, 8591]
assignee: "ttraenkler/explicit-resource-management"
---

# A read value changes with its variable

Found while building `using` declarations (#8591). On the Prepared path (main `e28ee648be`):

```js
function* g() {
  let a = 0;
  try { log(a++); yield a; } finally {}
}
```

logs `1` instead of `0`. Nothing is refused; the answer is wrong.

## Cause

A `try` with a `yield` in it runs as a state graph. A variable the region writes lives there in one phi, which each
write updates in place, so that a handler sees the last value (#8137). A read of the variable was only another name of
that phi: after the next write it stood for the new value.

## Implementation Plan

Target structure: the change stays in the state graph, where slots become values. No new module.

- `suspending-state-graph.ts`: `walk` gives a read of a pinned slot a copy where the value is used after a write of the
  slot (`outlivesWrite`). Every other read stays an alias, so generators without the pattern keep their bytes.
- `suspending-state-joins.ts`: `copyOf` makes the copy. `writeSlot` uses it when a slot that is not pinned takes the
  value of a pinned one. The in-place update of a phi is one helper (`assign`) for both.

Acceptance: the three programs of the test answer as node does; the test262 generator files keep their verdicts.

## Result

2026-12-23, Prepared path, standalone, base main `e28ee648be`:

- The three programs of `tests/issue-8714.test.ts` answer as node does. Two smaller ones of the same kind gave wrong
  answers on main (`1,2,2,2,2,4` instead of `1,2,2,1,1,2` for a swap).
- 67 test262 files with a generator, a `yield` and a `try` that passed on main `e5731fa4c2` all pass.
- Seven programs without the pattern, one of them with a generator, have the same bytes as on main.
- `tests/issue-8137…` passes. In `tests/issue-8139…` the test "a yield* of a primitive…" fails, with and without this
  change.
