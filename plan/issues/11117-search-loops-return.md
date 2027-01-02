---
id: 11117
title: "A loop that returns when it has found something makes its last turn twice"
status: done
created: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: loops
goal: performance
related: [9479, 10111, 10764, 11096]
---
# #11117 — Search loops return by themselves

    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];

The copy of a loop for its usual turns (#9479) takes a way out of the loop as a rare arm (#10764). So it stops in front of
that turn, and the loop behind it makes the turn again, with all its tests, and returns. A short search spends much of
its time there.

## Implementation Plan

The copy leaves by itself where it can:

- `analysis/usual-turns.ts` names the arms (`exits`): they end with a `return` or a jump out of the loop, and have at most
  60 operations together in one loop. An arm that can also `continue` the loop stays with the loop. No store of the turn may wait behind its last test, because the way out would miss it, and no code
  behind the loop may read a value of it (`finishes`).
- `passes/usual-turns.ts` puts a copy of the arm where the test fails. In front of it, the slots of the loop get what the
  turn has, because the arm and the code that it goes to read those. The existing `SecondCopy` makes the copy, so its labels and
  allocation sites are its own (closures, objects and strings in a way out).
- Four private copies of `irValueTypes` (two in `runtime/`, two in `async/`) are removed.

Requirements:

- the same answers as before for `return`, `break`, `break` and `continue` of an outer loop, and variables that the turn
  has written before it leaves;
- faster in two unrelated programs, slower in none;
- no layer grows.

## Result

Milliseconds per run, Node 22 (V8), 2027-01-02:

| Program | V8 | WasmGC before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| sudoku board, `ok(r, c, v)` | 1.4 | 3.2 | 2.6 | 3.3 | 2.4 |
| comparing rows of a table | 0.3 | 1.0 | 0.7 | 1.3 | 1.1 |

57 of 59 programs keep their bytes; the two others are boards, 18 to 30 bytes larger.

An independent review found no wrong answer, but programs that no longer compiled: a `continue` inside a way out, and
closures, objects or strings made there. Both are repaired and in the test.
