---
id: 10997
title: "Straight code that reads and stores elements makes its tests once"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9407, 9479, 10111, 10720]
layer-budget-allow-middle:
  count: 216
  reason: "2027-01-01: copies for code outside of loops are new, and nothing in the compiler did that before. The part that loops and straight code share is written once (125 lines moved out of the loop copies), so only the search for stretches, their results and the pass over both are added."
---

# #10997 — A copy for the usual case, for any stretch of code

## Problem

`permute` of "Are We Fast Yet" spends its time in

```js
swap(i, j) { const tmp = this.v[i]; this.v[i] = this.v[j]; this.v[j] = tmp; }
```

which took 140 machine instructions against about 30 in V8. Each read and each store asks whether the array has the element and
whether the number is an int32. Behind the rare arm of such a test the code goes on as behind the usual one, and a rare arm may run
anything, so nothing that the test found out holds any more: the next access asks for the array, its length and the index again, and
a number that came out of the vector is tested when it goes back. Loops have had an answer to that since #9479 and #10111: a copy that
is left at the first rare arm. Code outside of loops, and in loops that call something, had none.

An experiment by hand (the two shapes in the text of the module, main 1552484f91 with the branches of this lane, best of several
runs): 90 ms as it was, 49 ms with such a copy of `swap`; V8 takes 46.

## Implementation Plan

One rule for both: **a run of code with its usual arms only, whose stores stand behind all its tests, can be given up at each
test as if it had not begun.** A turn of a loop is such a run, and so is a stretch of straight code.

- `WorkBehindTests` (`src/ir/analysis/work-behind-tests.ts`): what the question about a turn asked instruction by instruction is a
  class that takes one instruction after the other. A turn must be taken whole; a stretch ends at the first one that is not.
- `writtenSlots` (`carried-slots.ts`): the part about slots that is true for any run, without what a loop carries.
- `UsualCopy` (`src/ir/passes/usual-copy.ts`): what `TurnCopy` did for any run. `TurnCopy` keeps what is about turns (slots of its
  own, int32s that are carried, steady steps in front), and `StretchCopy` adds where the results go.
- `usual-stretches.ts` in `analysis/`: a stretch goes from a test to the last test or store that one run can take, and begins early
  enough to hold what only its rare arms need. It needs two rare arms that come back: behind one alone there is nothing to ask again.
- `usual-copies.ts` in `passes/`: the one pass over a function that puts both kinds of copies in front of their code, with one budget.
  Code of a loop that has a copy gets none of its own.
- What later code uses of a stretch goes through slots that both write. What no slot can hold (a reference whose class is known) touches
  nothing and is computed again behind both.
- A copy makes no test twice. That holds for the copies of loops too.

Acceptance: answers as the JS engine gives them for every case and for random code; the loops of eight programs and sixty random loops
keep their bytes through the split of `TurnCopy`; `permute` comes near V8; no other program gets slower.

Code quality: no function of the copy exists twice, the analysis of a turn and of a stretch share `WorkBehindTests` and `writtenSlots`.

## Result

Best of several runs in ms, built like the CLI, all branches of this lane together, 2027-01-01:

| program | before | after | V8 |
| --- | --- | --- | --- |
| permute | 89 | 54 | 46 |

queens, havlak, richards, json, deltablue, cd and nbody get copies too and take the same time within the noise of the machine; the
other programs of the suite keep their bytes. Acorn: 7.69 ms before and after on linear memory, 7.91 and 7.93 with WasmGC, 0.2 % larger.

- The split of `TurnCopy` alone: byte-identical for seven programs of the suite and sixty random loops against main 1552484f91.
- `tests/issue-10997-usual-stretches.test.ts`: ten shapes with the starts of the loop tests (holes, NaN, −0, places past the end,
  arrays that are null, one array as both), and sixty random pieces of code. The harness is that of the loop tests, moved to
  `tests/helpers/array-code.ts`.
