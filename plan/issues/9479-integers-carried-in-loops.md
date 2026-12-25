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
# 2026-12-25: two operators more in the one union of operators, and in the one table of what they answer.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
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
   - `word-values.ts`: a variable of safe integers past int32 that a word is computed from is an i64 (`i64.sub`, `i64.mul` are new operators).
4. `index-variables.ts`: a conversion is exact behind a test that the other way jumps away from, so it needs no saturation.
5. Reused: `NewValues`, the rare arms of #9407, `IntegerRanges`. The label and size questions of `guarded-number-loops.ts` move to
   `analysis/loop-copies.ts`, which both passes use.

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
- Random programs: 1,280 loops over random arrays, carries, starts and steps agree with node, 400 of them built with
  `JS2WASM_IR_CHECK_PROOFS=1`; 1,261 functions of these modules have an `i64.mul` or `i64.sub`.
- The tests fail if the copy begins with `-0`, or if an element is not tested.

## Open

- A copy that is left does not begin again: one hole in an array sends the rest of that call to the old loop.
- A test behind a store keeps a loop from being copied, for example with two stores in a turn.
- A counter that grows in a loop which has a carry too is an f64 in the copy.
- The same test can stand twice in a turn (`this_array[i]` is read twice); V8 drops the second one.
- The vectors of the arrays are read again in each turn; read once they save about 2 % more.
