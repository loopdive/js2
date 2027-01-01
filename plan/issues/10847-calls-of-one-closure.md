---
id: 10847
title: "A call that can run one closure only calls its code directly"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9173, 9360, 10790]
layer-budget-allow-middle:
  count: 39
  reason: "2027-01-01: one pass of 18 lines and the question which closure a call runs; the general call of a closure stays for all others"
---

# #10847 — A call that can run one closure only calls its code directly

## Problem

The flow of the program's closures (#9173) gives each call the closures that it can run. It served only for their types: even
where there is one, the call fetched the code from the closure and called through the reference.
Only a `const` that holds a function of its own file was called by its name (#9360), not `const add5 = makeAdder(5)`, a closure in an
object, or one that is passed.

## Implementation Plan

- `functions/known-closures.ts` keeps the closures of each call, `shared/known-closures.ts` the one, where it is always the same
  (`KnownClosure.only`).
- `functions/constant-callees.ts`: `onlyCodeOf` names the unit of its code. None for an inner function of one with several bodies,
  as it has code in each.
- `closure.call` carries that name (`only`). It stays the general call until the whole program is lowered, because the unit that
  makes the closure can still be refused, and then there is no such code.
- `passes/call-only-closures.ts`, the first pass over the finished program: it makes a direct call of each whose code is there, with
  the closure as the first argument. The passes that follow calls by name (what a function changes, which values it gets and
  gives) then count it, and the engine can put the code in place of the call. Our own inlining still takes no function with captured
  variables.
- Done when such a call has neither `call_ref` nor `call_indirect` on both backends, and when a missing closure, one before its
  declaration, and one whose maker is refused answer as before.

## Result

ms, best of 18 runs in three processes, Node 25, `--target wasi`, level 3, 2027-01-01, main 82ad2a79e4 with #10754. "Well compiled from
the start" is `node --no-liftoff`: V8 then has not watched which code a reference leads to, as an engine that compiles ahead of time.

| 20 million calls (`composed`, `objects`: 10 million) | before | after | V8 | well compiled from the start, before | after |
| --- | --- | --- | --- | --- | --- |
| `add5(i)` of a maker | 24 | 12 | 34 | 81 | 12 |
| `counter.up()` | 21 | 21 | 45 | 67 | 22 |
| `compose(f, g)(i)` | 56 | 24 | 16 | 74 | 25 |
| `pick.f(point)` | 48 | 45 | 46 | 67 | 60 |
| `shapes.area(i, 2)` | 225 | 98 | 36 | 89 | 64 |
| `each(n, (v) => { s += v; })` | 54 | 50 | 135 | 12 | 12 |

`tests/issue-10790-callback-versions.test.ts` counted a version of `reduce` for its one literal. A function that gets only one literal
needs no version now, so the test passes two.

Acorn and Richards compile to the same module as before, DeltaBlue to one of 300 bytes less, at the same speed.

Tests: `tests/issue-10847-only-closures.test.ts` (14 programs on both backends). The 160 test files that this change and #10846 can touch
passed before the merge with main, the five about closures again after it.

## Review

A review with fresh context ran 25 files with about 200 cases on both backends and found no answer that this change makes wrong. Two
of the tests did not show what they were there for: one is gone, for the other there is now a program that traps without the rule for
functions with several bodies. The call asks for the code only where no constant target is known. The review also found an older
fault, the same on main: a function in a private field that is assigned again (`this.#f = g`) traps when it is called.
