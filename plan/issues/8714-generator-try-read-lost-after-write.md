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

The same holds for every value that is only passed on: `var x = c ? a : a` is one more name of the phi, since a join whose
arrivals agree passes their value on.

## Implementation Plan

Target structure: the change stays in the state graph, where slots become values.

- `suspending-state-graph.ts`: `walk` asks after each instruction whether its result is the phi of a pinned slot
  (`keepValue`). The rule belongs to the value, so it covers a read and a join alike. Where a use follows a write of the
  slot, the result becomes a copy. Every other value stays an alias, so generators without the pattern keep their bytes.
- `suspending-write-order.ts` (new): what a buffer writes and uses, in order. One backward pass notes the last use of
  each value and the writes of each slot, so the walk of a buffer stays linear. `writtenSlots` moves here from
  `suspending-state-joins.ts`, which keeps states, slots and joins only.
- `suspending-state-joins.ts`: `copyOf` makes the copy. `writeSlot` uses it when a slot that is not pinned takes the
  value of a pinned one. The in-place update of a phi is one helper (`assign`) for both.

Acceptance: the programs of the test answer as node does; the test262 generator files keep their verdicts; a long
generator compiles as fast as before.

## Result

2026-12-23, Prepared path, standalone, base main `066892b20c`:

- 800 repeats of `yield 1; t = a; a = a + i; s = s + t;` in one `try`: the whole compile takes 227.3 s of processor time, main 229.3 s, with identical binaries. The new pass itself needs 9 ms for a list of that size.
- The five tests of `tests/issue-8714.test.ts` and the nine of `tests/issue-8137-ir-generator-yield-try.test.ts` pass. One more generator with 22 such shapes (operands, arguments, logical operators, nested regions, loops, labels) answered as node does.
- 67 test262 files with a generator, a `yield` and a `try` that passed on main `e5731fa4c2` all pass.
- Eight programs without the pattern, one with a generator, have the same bytes as on main.
