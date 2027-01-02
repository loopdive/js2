---
id: 11114
title: "An array that holds undefined counts as one with holes"
status: done
created: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [9115, 9848, 10807, 10831]
---
# #11114 — Undefined is no hole

    for (let k = 0; k < 4; k++) m = m[0].map((_, j) => m.map((r) => r[j]).reverse());    // turns a table

A proven array (`analysis/object-flow/proven-arrays.ts`) is a plain vector. `map`, `forEach` and the other methods that
visit elements pass a hole over, and the vector does not tell a hole from undefined. So an array that could hold
undefined was refused as soon as such a method ran on it, and with it every array that it meets. `r[j]` can always be
undefined for the analysis, so each table that is made by `map` and mapped again was made of general objects.

## Implementation Plan

Only arrays that can have a hole are refused. An array gets one by

- a literal that leaves an element out, or `Array(3)`;
- a store under an index, which can be past the end, or a `delete`;
- a `length` that is set, or a `pop`;
- `map`, `slice`, `concat` and `filter` of an array with holes, as before.

`push`, `map` itself, a spread and `Array.from` store undefined as an element. The flow analysis already notes the
stores and deletes (`AbstractObject.iterated`), so nothing new is tracked. `proven-arrays.ts` asks, `array-makers.ts`
says which code makes holes. Two places relied on the refusal and change with it:

- `indexOf` of an element that is undefined finds it (`classes/proven-array-searches.ts`);
- a copy into an ordinary array takes undefined for a hole, so there the question stays whether the array holds undefined.

Not here: an array that can have holes but never holds undefined could be visited with a test for each element.

Requirements:

- turning a table is as fast as in V8, with and without `reverse`, in a function or in the loop;
- holes are still passed over: `[3, , 1].map(f)` calls `f` twice, `[3, undefined, 1].map(f)` three times;
- no layer grows.

## Result

Milliseconds per run, best of up to 80, Node 22 (V8), WasmGC and linear memory; table of 200 by 200:

| Program | V8 | WasmGC before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| turned five times in a loop | 2.1 | 8.3 | 1.0 | 22.3 | 1.1 |
| turned by a function | 1.1 | 7.2 | 1.0 | 12.6 | 0.8 |
| transposed five times | 1.0 | 5.6 | 0.8 | 10.4 | 0.7 |
| transposed once | 0.3 | 1.5 | 0.3 | 2.4 | 0.3 |

Of 59 programs, 58 keep their bytes. 540 random programs with holes and undefined answer as Node does.
