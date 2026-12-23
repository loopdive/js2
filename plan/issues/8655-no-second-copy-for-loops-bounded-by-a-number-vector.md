---
id: 8655
title: "Emit a loop bounded by the length of a proven number vector once, not twice"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: low
horizon: s
feasibility: easy
task_type: performance
area: ir
language_feature: loops
goal: performance
depends_on: [3760, 8369, 8382]
related: [8394]
assignee: "ttraenkler/claude-ir-dependence"
---

# Emit a loop bounded by the length of a proven number vector once, not twice

## Problem

`for (let i = 0; i < d.length; i++)` gets two copies behind a check of `d.length <= 2^30` (#3760), because an ordinary array
may claim any `length`. A number vector of #8369 cannot: a program that stores into its `length` gets no vector, so the
length is at most the number of elements in memory, far below 2^30.

Both copies are right and equally fast, since #8382 stores the counter as an i32 in the general one too. Only the code is
larger. With #8394 both copies are also unrolled: `for (i < d.length) for (k < 9) s += b[k] * d[i]` has eight loops
where four are enough.

## Implementation Plan

1. `SourceNumberVectors.isVector` (#8369) is the proof that no code sets the `length`: any use of the array but an element,
   a read of `length`, a `push` of one number or a second name keeps the realm array. The Prepared resolver passes it on as
   `isNumberVector`, next to `elementExists` (#8382).
2. `kindOfName` in `src/ir/control-flow/checked-counter-loop.ts` said `"numbers"` for every array of numbers. On the
   Prepared path only a proven vector has that type; the other lanes also give it to an annotated `number[]`, whose `length`
   the program may set, and have no proof. So the function asks the resolver about the name, after the type: the proof groups
   the names of a function by their text, and also says yes to a module's array that shares the name of a vector in an inner
   block.
3. `counterCheckOf` (`src/ir/analysis/counter-loop-copies.ts`) already left strings out of the check. That kind is now called
   `"short"` and covers both.

### Acceptance criteria

- [x] The loop above is emitted once on the Prepared path, with an i32 counter.
- [x] An array whose `length` the program sets keeps the check.
- [ ] `IN_TWO_COPIES` in `tests/issue-8394-unroll-and-jam.test.ts` is empty and gone. That test is on a later branch, and
      changes there.

## Result (2026-12-23)

Number of loops on the Prepared path, without those that fill `d` and `b`:

| Source | before | now |
| --- | --- | --- |
| `i < d.length`, `i <= d.length`, `i < d.length - 1`, `i < d.length + 1`, `i > -d.length`, a second name of `d` | 2 | 1 |
| `for (i < d.length) for (k < 9)` | 4 | 2 |
| `for (i < d.length) for (k < b.length)` | 3 | 2 |
| `i < d.length` in steps of 2 or 536870912 | 2 | 1 |
| `i < d.length` with a `push` to `d` in the body | 1 | 1 |

All of them have int32 counters. A step of 1073741824 below `i <= d.length` may reach 2^31, so that counter stays a Number, as
does one that starts at `d.length` or is bounded by `Math.min(n, d.length)`: neither had a second copy before.

The nest with `k < 9` is 599 bytes instead of 767 as a whole module, the first line 518 instead of 605.

An array whose `length` the program sets is a realm array on the Prepared path. Its loop has one copy with a Number counter,
as before; on the ordinary and the legacy path nothing changes. 33 programs set the `length` past int32 in different ways,
also next to a number vector of the same name: 28 compute what the JS engine does, 4 are refused, and one throws, as it does
on main (`Object.assign(o, { length: 5 })` throws whatever `o` is).

### Known limits

- `const n = d.length; for (let i = 0; i < n; i++)` still has two copies: the check reads `n` as a Number, and nothing says
  that it is a `length`.
- `i < d.length * 2` keeps its Number counter: the range proof allows a `length` of 2^30, which twice is past int32.
