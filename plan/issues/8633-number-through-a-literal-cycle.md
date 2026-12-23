---
id: 8633
title: "Prepared IR path: a number that goes through an object literal and back into its slot aborts the function"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/session-e
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8668]
related: [8049, 8391, 8492, 8508, 8668]
---

# #8633 — a number that goes through a literal and back into its slot aborts the function

## Problem

Both TypeScript programs were right before #8492 (main 692079df2a). They abort on main b7928fa208 and with #8668: "a
dynamic value flows into number without a conversion (ReturnStatement)". Measured 2026-12-23.

```ts
function count(n: number): number {
  let x = 0;
  for (let i = 0; i < n; i++) { const v = { x: x + 1 }; x = v.x; }
  return x;
}
function fib(n: number): number {
  let a = 0, b = 1;
  for (let i = 0; i < n; i++) { const p = { a: b, b: a + b }; a = p.a; b = p.b; }
  return a;
}
```

With `let x: number = 0` the first one is right since #8668. In JavaScript both are right too, but `x` is the dynamic
value there and each round boxes a number.

## Cause

`x` is dynamic if `v.x` is, `v.x` is planned as a number unless the literal stores the dynamic value, and the literal
stores `x`. `source-dynamic-locals.ts` finds the least set of dynamic locals, but the plan of a member read is asked
from outside of that set: while a plan is being made, a second question for it answers "dynamic" (#8668, part 4).

## Implementation Plan

All these questions rest on each other: what a local holds, what a function answers, which home a top-level binding has,
and how a member read is planned. They become the questions of one least fixpoint, which starts each at "not dynamic" and
asks again whatever read a "no" that turned into a "yes".

1. `src/ir/analysis/least-fixpoint.ts` comes from PR 8469 (#8378) at 7d3f9bee53, with one exported type name more. #8378
   and #8433 build on it too, so this change takes their form and they merge on top.
2. `source-dynamic-provenance.ts`: what a declaration holds or a function answers is one question (`mayCarry`), and
   whether a member read stays dynamic is another. The plan itself is made for from-ast only outside of the fixpoint. The
   remembered answers with a fail-closed "dynamic" for a question met again go, and so does the exception for a `var` that
   stores itself.
3. `source-dynamic-locals.ts`: its own fixpoint goes. Two questions of the shared one are left: from-ast widens the local,
   and its value may be the dynamic value.
4. `source-dynamic-contracts.ts`: a function that only returns its own calls has no value the fixpoint could find. The
   checker says `never`, and its result stays dynamic, as before.

5. (After the review.) A local that stays a number takes what a compound assignment gives it. `a *= v` with a dynamic `v`
   aborted wherever `a` was a number, and until now the cycle had made `a` dynamic. `compoundWriteAdmissible` admits the
   dynamic right side beside a number slot for every operator but `+=`, as PR 8469 (#8378) does; from-ast then reads it
   with the ToNumber that `a = a * v` uses.
6. (After the review.) `prepare-ordinary-object-access.ts`: the plan of a member read asked every reference to the object
   again. It keeps the set of symbols that are used as more than the receiver of a plain read, gathered once.

**Quality criterion:** one fixpoint for all of them; no other place remembers an answer while it runs.

**Correctness criterion:** both programs answer 5 and 13; the cycles of
`tests/issue-8668-object-literal-member-reads.test.ts` that hold a string at the end stay right.

## Result

Measured 2026-12-23, standalone, Node 22.23.5, against f364577f90 (PR 8634).

| What | Before | Now |
| --- | --- | --- |
| `count`, `fib`, `crossed` (two literals that store each other's value) | abort | Node's answers, `f64` slots |
| `getter` (a cycle through a getter that captures the local) | abort: the capture is no number | Node's answer |
| `nested` (a cycle through the function's own result) | right, but `x` is the dynamic value | right, `f64` slot |
| 258 small TypeScript functions without an abort | 120 | 120, no row differs |
| 327 JavaScript programs right | 298 | 298, no row differs |
| 146 probe programs of #8668 | | no row differs |
| CPU of a compile, median: `TypedArray/prototype/reverse/name.js` | 19.6 s | 19.7 s |
| the same: `Object/defineProperty/15.2.3.6-4-1.js` | 1.3 s | 1.1 s |

The two test262 modules have the same size as before.

After the review, measured 2026-12-23 against PR 8634 (f0157f4867, the random programs against 44fe6e5cb9). None is wrong; the
others abort. Of the 113, the three forms on `a.foo` under "Left" are lost; of the random ones, none:

| What | PR 8634 | Before the review's fixes | Now |
| --- | --- | --- | --- |
| 113 programs, mostly the twelve compound assignments with a dynamic right side | 73 right | 24 | 87 |
| 200 random TypeScript programs of literals, locals and the twelve operators | 71 right | | 177 |
| 200 random JavaScript programs of the same kind | 105 right | | 181 |
| CPU of a compile, 2,400 times `a = o.x + a` | 13.2 and 13.3 s | 15.8 and 18.0 s | 12.6 and 12.9 s |

**Simplified:** three ways to handle a question that meets itself become one: the locals' own fixpoint, the remembered
answers with a pending "dynamic", and the exception for a `var`'s own stores. The list of every reference to a symbol is
gone as well.

## Left

- A nested literal (`{ p: { x: a + 1 } }; a = o.p.x`) with an annotated result aborts, before #8492 too: only a member of
  the literal itself has a plan.
- `a.foo`, `a.foo = 1` and `for (x of a)` on a local of such a cycle abort by name (no wrong answer). They aborted before
  #8492 (main 692079df2a) and answer as Node only since, because the cycle made the local dynamic. Without a cycle
  (`let a = 3; a.foo`) they abort on main too: these uses have no lowering over a number yet.
- `let a = 7; a &= v` with a dynamic `v`, where the local is an int32 (`&= |= ^= <<= >>=`), aborts as on main. PR 8469
  cures it.

## Tests

- `tests/issue-8633-number-through-a-literal.test.ts`
- `tests/issue-8633-least-fixpoint.test.ts`
- `tests/issue-7375-compound-non-numeric-rhs.test.ts`: the table's new row, and one that was outdated since #8533 (`**=`)
- `tests/issue-8049-prepared-dynamic-widening.test.ts`: `d -= arr[0]` and `p *= arr[1]` run now, in `f64` slots
