---
id: 9479
title: "A loop that carries an integer through a sum computes its usual turns in i32 and i64"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8891, 9050, 9313, 9407, 9454]
assignee: "ttraenkler/claude-octane"
---

# Integers that a loop carries

## Problem

`am3` has 84 % of the time of Octane's crypto (#9454), 744,212 turns in 66,389 calls for one run:

```js
while (--n >= 0) {
  var l = this_array[i] & 0x3fff; var h = this_array[i++] >> 14; var m = xh * l + h * xl;
  l = xl * l + ((m & 0x3fff) << 14) + w_array[j] + c;
  c = (l >> 28) + (m >> 14) + xh * h; w_array[j++] = l & 0xfffffff;
}
```

Nothing proves that the arguments `i`, `j` and `c` are integers, or that an element is one. So a turn computes in f64, converts the
sum to an int32, and has a slow arm for each access and each conversion.

### What costs what

Changes made by hand in the text of the optimised module of 59d2455fcb, wall time of a run in µs, minimum / 10th percentile of 600 single
runs in 4 alternating processes (node 22.24, busy box):

| Change of the loop | µs |
| --- | --: |
| none | 6929 / 8291 |
| `c` as i64, with a test that the element's part of the sum is an integer; the first read of `this_array[i]` reused | 6404 / 6829 |
| a loop in front with `i`, `j` as i32, `c` as i64, that is left where a test fails | 4420 / 4694 |
| the same, with the vectors of both arrays read once in front of it | 4322 / 4603 |

The chain of conversions through `c` is not the larger part. In V8's machine code a turn has about 150 instructions, and about 28 of them
move values from or to the stack, because the slow arms need the f64 of `i` and `j` beside their i64. A loop without those arms keeps
everything in registers.

## Implementation Plan

1. `analysis/usual-turns.ts`: which loops carry an integer: a variable is added to something of which only the low 32 bits count. A turn of
   its usual arms (the arms not marked `rare`, #9407) has to be free of effects up to its last test, so that it can be given up. A loop
   without a rare arm gets no copy, and neither does one whose variable only grows (`at = at + 1`): `loop-growth.ts` bounds that one by the
   loop itself, which the copy hides.
2. `passes/usual-turns.ts`: a copy of the loop in front of it. It runs if the carries and the keys begin with an int32, bit by bit, so `-0`
   does not. A rare arm becomes an exit, and so does an element that is no int32 where only its low bits count. The slots are written at the end of
   a turn, so the old loop takes over at the beginning of the turn that was given up.
3. The copy has no numeric code of its own: `narrowIntegers` finds the ranges behind the tests. It needs three facts more:
   - `slot-tests.ts`: an index below the length of a vector is below it as a number (so `i + 1` stays an int32);
   - `value-ranges.ts`: `-0`, or a product that can be `-0`, adds nothing to an integer;
   - a variable of safe integers past int32 that a word is computed from is an i64. That was a part of `word-values.ts`; since the merge
     with #8964 its `widenIntegers` does it (see "Merge" below).
4. `index-variables.ts`: a conversion is exact behind a test that the other way jumps away from, so it needs no saturation.
5. Reused: `NewValues`, the rare arms of #9407, `IntegerRanges`. What it shares with `guarded-number-loops.ts` is in
   `analysis/loop-copies.ts`: the budget, the labels, and `LoopCopy`, which renames.

- **Correct because** the copy only makes turns whose tests all hold, on the same values, and gives a turn up before it has done anything.
  Ranges, not the tests, decide what is computed as an integer; without a range a value stays an f64.
- **Quality criterion:** no second numeric lowering, nothing about crypto, no copy of a loop without a carried integer.

## Result (2026-12-25)

CPU per run in µs, wasm-opt O4, node 22.24, processes that alternate with the base 59d2455fcb, minimum / median, 6 rounds for crypto, 4 for
navier-stokes, 3 for the others, load 4 to 9. Another program on the same core makes a run about 1.6 times as long, which the medians show.

| | Base | #9479 |
| --- | --: | --: |
| crypto | 7031 / 9003 | 4313 / 7063 |
| navier-stokes | 4359 / 6218 | 4380 / 6081 |
| richards | 76 / 112 | 77 / 108 |
| deltablue | 192 / 314 | 205 / 329 |
| raytrace | 722 / 842 | 717 / 1015 |
| splay | 634 / 4824 | 881 / 5003 |

- Only crypto gains. In richards, navier-stokes and splay one function differs from the base, the random numbers of the harness, which gets
  smaller because `x + -0` keeps its range (44108 to 19640 characters of text in richards). The other differences are noise.
- V8 needs about 2.2 ms for crypto (#9454, not measured again), so the distance goes from about 3.2 to about 2 times.
- crypto after wasm-opt: 418,588 bytes. The Acorn module (one JavaScript file) is valid.
- Random programs: 1,280 loops over random arrays, carries, starts and steps agree with node; 1,261 functions of these
  modules have an `i64.mul` or `i64.sub`. 400 of them were also built with `JS2WASM_IR_CHECK_PROOFS=1`. That
  tests the ranges and not the i64 operations: `checkProofs` takes the place of `narrowIntegers`, so such a build computes
  in f64 and has none. Only the ordinary builds cover the i64 operations, by their answers.
- The tests fail if the copy begins with `-0`, or if an element is not tested.

## Review (2026-12-25)

An independent review of 3c08fa14aa. After the changes the modules of crypto, navier-stokes, richards, deltablue, raytrace,
splay and Acorn, and those of 320 random loops, have the same bytes as before.

| Finding | What was done |
| --- | --- |
| C1: the test of an answer can stand behind a store in its arm, so the loop behind the copy stores again | Fixed. `UsualTurns.testsAnswer` says which branches get that test. The pass asks it, and `canStartOver` too, behind the arm. No JavaScript program is known that reaches it; `tests/issue-9479-usual-turns.test.ts` has it in IR and fails without the fix. |
| Found with C1: the condition of the loop is a test as well, and can stand behind a store of its own | Fixed in `canStartOver`. A program reaches it: `while (s = a[n] + h, h = (s >> 2) * 5, a[n] = s & 255, n-- > 0) {}` made its last turn twice. The case "a store in the condition" fails without the fix. |
| Q1: two loop copiers | Both extend `LoopCopy`, which has the names of the values, the labels and the walk through nested instructions. What they do with slots, boxes and tests has nothing in common and stays apart. |
| Q2: labels inside of the copy keep their names | Fixed: `LoopCopy` moves them (`relabelled`), with a test. The copied loop itself needs no label, as nothing jumps to it. |
| Q3, Q4: `isWideSlot` in `solved` | A method that remembers its answers. The comment on the questions is true again. |
| Q5: three operator tables | One, `ARITHMETIC` in `word-operations.ts`, with `isArithmetic`. The table in `operator-ranges.ts` stays: it answers for i32 too, and says that a product may be `-0`. |
| Q6: `UsualTurns.condition` | Removed. |
| Q7: instructions built twice | `core/statements.ts` has `NOTHING`, `leave`, `labeledBlock`, `readSlot`, `writeSlot` and `statementIf`. `branch-on-operands.ts` and `check-proofs.ts` use it too. The modules of `program/` that import the last three from their old places still can. |
| Q8: two budgets | `CopyBudget`: 400 instructions for the copies of one function. That was the rule for number loops. The usual turns had 400 for each loop, without a limit for the function. The same bytes as above show that no program measured here reaches the new limit. |
| Q9: work for functions without such a loop | `usualTurnsIn` looks for a loop with a rare arm first. The cast is gone. |

## Merge with the second speed train (2026-12-25)

- `widenIntegers` (#8964) computes integers past int32 as i64 behind `narrowIntegers`, and gives the carry of a copy its i64 too. The i64 slots
  that this issue had added to `word-values.ts` and `narrow-integers.ts` are gone: the same loops get an i64, and crypto is as fast without them.
- One table: `ARITHMETIC` in `word-operations.ts` replaces the tables of `word-values.ts` and `wide-values.ts`. The labels of a copy come from
  `core/labels.ts`.
- The copy is made in front of `splitTestedValues` (#9309), so that its own tests bound its variables.
- Still needed, each measured alone on crypto, minimum µs: all 4378; without the sum with `-0` in `value-ranges.ts` 10564; without the
  index below a length in `slot-tests.ts` 7116; without the test that is jumped away from in `index-variables.ts` 10065.

CPU per run in µs, wasm-opt O4, 4 rounds of alternating processes, minimum / median:

| | 47cedbdd29 | merged |
| --- | --: | --: |
| crypto | 8004 / 8123 | 4365 / 4515 |
| navier-stokes | same module | same module |

2,720 random loops agree with node. 960 of them were also built with `JS2WASM_IR_CHECK_PROOFS=1`: every range and every index holds. That build
traps for a `-0` that nobody tells from 0, with and without this issue, because `check-proofs.ts` does not know #9277 yet; the 960 were run
with a check that does.

## Open

- A copy that is left does not begin again: one hole in an array sends the rest of that call to the old loop.
- A test behind a store keeps a loop from being copied, for example with two stores in a turn.
- A counter that grows in a loop which has a carry too is an f64 in the copy.
- The same test can stand twice in a turn (`this_array[i]` is read twice); V8 drops the second one.
- The vectors of the arrays are read again in each turn; read once they save about 2 % more.
