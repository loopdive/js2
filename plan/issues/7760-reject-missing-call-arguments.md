---
id: 7760
title: "Reject missing arguments in calls and constructor calls"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: compiler
goal: core-semantics
related: [537]
---

The compiler accepts `f(1,,2)` after the TypeScript parser reports TS1135, because the
diagnostic is downgraded and allowed through the syntax gate. The original Sputnik
file `language/expressions/call/S11.2.4_A1.3_T1.js` expects a parse-phase SyntaxError.
Arguments may end with a comma. Each argument position before that comma needs an
expression or spread expression. Array literals have separate rules that permit holes.

## Implementation plan

Remove TS1135 from the ordinary single-file and shared graph syntax tolerance set,
the object compilation syntax tolerance set, and the diagnostic downgrade set.
Keep the existing parser diagnostic and existing Prepared frontend rejection
receipt. Preserve the other TypeScript recovery allowances from issue 537.

## Evidence

- TypeScript's parser reports TS1135 for the missing argument in ordinary calls,
  constructor calls and optional calls. It reports no error for a valid trailing
  comma or array hole. V8 agrees in these controls.
- Across all 53,869 pinned Test262 JavaScript files, including all 9,029 files in the
  project ES5 manifest, the original error is the sole TS1135 occurrence.
  Node 25.9.0 rejects that source with a SyntaxError.
- In the nine-file original Sputnik argument-list cohort on upstream `47053a918`
  and Test262 `b363f29d`, Required Prepared standalone goes from 1/9 to 2/9.
  One genuine frontend parse negative is gained. The single verified IR execution
  and seven unrelated compilation refusals keep their verdicts.
- Focused tests exercise standalone Prepared rejection and its syntax receipt,
  ordinary object and binary rejection, and the legal trailing-comma and array-hole forms.
  Three valid witnesses produce identical bytes in both JS-host and direct standalone
  compilation, six pairs in total.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7794 (`0128c7d48f`, 2026-12-06); the test262 file it names passes in the standalone baseline of 2026-12-25.
