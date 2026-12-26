---
id: 9139
title: "What the condition of a loop computes is computed again in the loop and behind it"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
goal: ir-full-coverage
sprint: current
related: [9051, 9138, 9128]
---

# #9139 — what the condition of a loop computes is computed again in the loop and behind it

## Problem

A scanner looks at the same character in the condition of a loop, in its body and behind it:

```js
const CODES = new Uint8Array(256);
let pos = 0;
function peek() { return CODES[pos & 255]; }

while (peek() === 32) pos++;
if (peek() === 43) plus++;
else if (peek() === 45) minus++;
```

With the calls gone (#9138), each `peek` is a read of `pos` and a load. Where the index is not known to be inside, it is an `if` with a value:
a comparison with the length, the load, and `undefined` or -1 in the other arm. Value numbering (`src/ir/passes/gvn-core.ts`) reuses a value
until its kind of memory is written (#9051), but not here, for two reasons:

- It only looks at single instructions. An `if` with a value has others inside of it, so the second `peek` was computed again as a whole.
- What a buffer of an instruction computes was forgotten at its end. That is right for an arm, which may not have run. But the condition of a
  `for` or `while` loop runs before the rest of each pass, and it is the last to run before the loop ends.

## Implementation Plan

**`src/ir/passes/gvn-core.ts`**

- **An `if` with a value gets a key** (`keyOfChoice`): its condition, its arms and their values, where what the arms define goes by its
  place instead of its id. It passes the same tests as any other candidate: it creates nothing, writes nothing, has no jump and cannot
  throw. Those tests already look at the arms, because `effectsOf` does.
- **The condition of a loop keeps its scope open** for the body and the update, and hands it to the code behind the loop (`processLoop`). A
  value from the condition is the one of the last pass that began, whether the loop ends at its condition or at a `break`.
- **Memory behind a loop without a `break` is what its condition left**, so a load in the condition serves the code behind it as well. With a
  `break` the body may have written something in between, and what it wrote stays written.
- A loop whose condition stands at the end of each pass (`postCond`) stays as it is.

**Two things that a shared value costs, each in a module of its own**

- `src/ir/passes/branches-taken-apart.ts`: later passes take an `if` apart that has a single use. `a && b` becomes a jump for each operand
  (`branch-on-operands.ts`), and a comparison with an element that may be missing moves into the arms (`fold-into-arms.ts`). Such an `if` is
  not numbered.
- `src/ir/passes/repeat-comparisons.ts`, behind all other passes: a comparison that more than one branch asks, and nothing else, gets a
  copy in front of each. A processor branches on the flags of a comparison, while a shared one is a number in a register that has to be tested.

**What followed from shared conditions**

- `src/ir/passes/constant-fold.ts`: two branches on the same condition, one in an arm of the other, now have the same value as their
  condition. In the arms of an `if` its condition is as good as a constant.
- `src/ir/analysis/loop-dependence.ts` and `src/ir/passes/unroll-and-jam.ts`: the body of an outer loop now uses what its condition loads. The
  accesses in the condition are compared with the others, a value that is the same in each iteration may be used, and one that is not
  keeps the loops as they are.

`bufferHasBrLabel` answers whether a loop has a `break`. It moves from the lowering to `src/ir/core/labels.ts`, next to the other questions about
labels, since a pass does not import the lowering. `isBranch` and `isComparison` join the questions in `src/ir/core/node-questions.ts`.

## Acceptance criteria

1. The `peek` above loads a character once in each pass of the inner loop and not again behind it.
2. Nothing is reused across a write of its kind of memory, out of an arm or out of a body.
3. The benchmark sets get faster in sum and not larger, and the passes that look for shapes of kind tests still find them (#8069, #8102, #8084, #8032).
4. Code quality: one way through the pass for every candidate, no second table of effects, one concern in each module.

## Result (2026-12-25)

Time compared with V8 running the same JavaScript, each module in processes of its own, median of 9 or more in turn; below 1.0 is faster
than V8. Before is the branch of #9138, now is that with this change.

| Program | Linear memory, before | Now | WasmGC, before | Now |
| --- | --- | --- | --- | --- |
| the scanner above | 1.98 | 1.40 | 1.85 | 1.21 |
| an evaluator of expressions, with #9128 | 1.34 | 1.09 | | |

The scanner's module shrinks from 1,491 to 1,347 bytes, and on WasmGC from 1,092 to 1,008.

Of 198 other programs, 115 change on each backend. Together their modules are 2.1 kB smaller of 1.4 MB, on WasmGC 2.2 kB of 1.7 MB. The
geometric mean of their times stays as it was (1.007 and 0.994, medians of 7 runs in turn). Two are faster on both backends: the outline of a
road takes 0.76 and 0.83 of the time before, a rolling median 0.81 and 0.87.

What the two modules for shared values are for, measured without them: programs made of `a && b` took up to 2 times as long, since the shared
answer became a number that is tested again.

## Limits

- **One program of the 198 is slower**, the placement of labels on a map: 1.34 times on linear memory. Its inner loop is shorter now, and V8 unrolls it
  four times instead of three. A clock cache takes 1.06 to 1.2 times as long; the loop that takes most of its time is the same in both modules.
- The slots of a function's own locals are not numbered, so a scanner that keeps `pos` in a local of the function around it gains nothing.
  A module variable and a field are memory, whose reads are.
- A test of an index is shared by all branches on it. Repeating these too changed 13 more programs, made none
  faster, and their modules 1.9 kB larger in sum.

## Tests

- `tests/issue-9051-memory-kinds.test.ts` ("#9139"): what the condition computes behind loops that write, jump to the next pass, contain a
  loop with a `break` of its own, or have an update. And where it must not be reused: after a write in the condition, a write in front of a
  `break`, a condition at the end, a value of the body. Two equal `if`, and five pairs that differ in one place. Three programs on both
  backends against the JS engine.
- `tests/issue-9139-repeat-comparisons.test.ts`: which comparisons are repeated, and which `if` are not numbered.
- `tests/issue-6941-constant-fold-scope.test.ts`: a condition in its own arms, in both, nested, and behind the `if`.
- `tests/issue-8394-unroll-and-jam.test.ts`: an outer loop that writes the element its condition reads, and one whose condition loads
  something that stays the same.

## Review

A review with fresh eyes ran its own programs against the change on both backends. What it found and what came of it:

- **A wrong answer.** An outer loop whose condition reads an element that the loop writes was unrolled and jammed, since only the accesses
  in the body were compared. The condition's count now as well. A new generator of random nests finds the old mistake in 3 of 70 programs
  and nothing in the code as it is.
- **Four of its nine programs were up to 2 times slower**, all with conditions that several branches ask. `branches-taken-apart.ts` and
  `repeat-comparisons.ts` came from that, and the four take as long as before.
- The first example of this issue did not change at all. The one above does.
- A comment claimed more than the code does, one type was written out twice, and one write was recorded twice. All are changed.
- Five of its deliberate mistakes went unnoticed by the tests. Four have tests now. The fifth is in code that this change does not touch.

Afterwards about 14,000 random functions and 240 random nests of loops answered as in Node on both backends, and 103 related test files gave the
same results as on main.
