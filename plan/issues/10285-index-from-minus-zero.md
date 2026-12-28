---
id: 10285
title: "`indexOf` that starts at -0 answers -0"
status: done
sprint: current
created: 2026-12-28
completed: 2026-12-28
priority: critical
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
---

# #10285: `indexOf` that starts at -0 answers -0

```js
1 / [true].indexOf(true, -0); // -Infinity, and Infinity in Node
```

`indexOf` of a proven array (#9979) counts from the place that `emitRelativePlace` answers, as a number, and answers the place
where it finds the element. A start of -0, or of -0.5, stayed -0. It fails on all three targets. The full test262 run on main
4bebb953a0 (run 52218076620, 2026-12-28) showed it: `built-ins/Array/prototype/indexOf/15.4.4.14-5-9.js` and
`fromindex-zero-conversion.js`. The run on 54cb14dc71 passed them, as arrays were proven in fewer programs there.

## Implementation Plan

- `emitRelativePlace` (`src/ir/array-methods/relative-index.ts`) adds 0 to the integer, which makes -0 a 0. So no caller has to
  think of it. The searches in vectors make an i32 of the place, so they never had the fault.

Acceptance: both files pass on WasmGC, linear memory and native; `tests/issue-10285-index-from-minus-zero.test.ts` compares
`indexOf`, `lastIndexOf` and `includes` with Node from -0, -0.5 and a -0 known only at run time.
Quality: one place, no case in a method.

## Result

As planned. The 673 test262 files of `indexOf`, `lastIndexOf`, `includes` and `at` pass on WasmGC, linear memory and native. The other receivers (arrays of unknown kind, with holes, array-like objects, typed arrays, texts) were right before.
