---
id: 11101
title: "Small methods that read a table stay calls in the loop around them"
status: done
created: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9138, 10899, 11090, 11096]
---
# #11101 — Small functions in loops

    get(y, x) { return this.cells[y][x]; }

`src/ir/passes/inline-small.ts` copies callees of up to 10 operations. Two accesses of an element are 15 to 17, so the
loop keeps its calls. And where a call stays, the loop has no copy for its usual turns (#10111) and reads each row again.

## Implementation Plan

All in `inline-small.ts`; no new pass:

- In a loop, a callee may have up to 30 operations if its usual arms call nothing: its tests can be made once in front of
  the loop, or once for several copies. As before, nothing larger than 10 goes beside a loop that runs more often.
- Such copies add at most 1,000 operations to a program, because most loops of a large one do not matter. And none goes
  into a recursive function, whose frame it would make larger.
- Operations in rare arms do not count, however many there are (the limit of 48 made them count in full), and an arm that
  throws is rare, which `analysis/usual-arms.ts` already says for the loops.
- A small caller may grow by 200 operations instead of 32, and 400 of the rare arms are free instead of 192: five accesses
  of a table fit into the loop around them.
- The shared read of a property keeps its calls everywhere, because the backend looks for them. So far only calls chosen
  by a profile were kept, and the larger limits would have copied the others (a JSON program got 25 % slower).

Requirements:

- a loop over `get` and `put` of a class is as fast as in V8;
- the same for a matrix in one flat array, for plain functions, and for a method that asks for the edges first;
- no measured program gets slower; the middle layer does not grow.

## Result

Machine time in ms, smallest of 4 × about 20 runs, 2027-01-02:

| Program | V8 | WasmGC before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| game board with `get` and `put` | 1.0 | 3.8 | 0.69 | 3.4 | 0.63 |
| matrix in a flat array, `get` and `set` | 3.4 | 12.9 | 2.9 | 10.5 | 2.9 |
| grid with `at` | 1.1 | 3.5 | 1.8 | 3.4 | 1.3 |
| `get` that asks for the edges | 1.1 | 3.5 | 2.1 | 3.0 | 2.4 |

- 48 other programs: 46 compile to the same bytes. The task scheduler grows by 0.5 % and keeps its time.
- The four above grow by 1.5 to 4 %. A program of 150 such loops grows by 2 % and compiles in 5.3 s instead of 5.1, one
  of 40 loops by 5 % (1.8 s instead of 1.6). Without the limit for the program they doubled.
- Recursion is as deep as before: 7,504 calls of a search with such a method in its loop.
- 200 and 400 are what the game board needs, which has five accesses in its loop. The other three are as fast with the old
  32 and 192. One more access in such a loop may lose the copies again.
- `inlineBody` counts arms that throw as rare for its other users too (`spare-objects`, `unfold-recursion`,
  `inline-callbacks`, `element-functions`).
- Not helped: a method of an object literal or a static method, and closures over the table. Their reads stay general.
