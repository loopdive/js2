---
id: 9876
title: "What a JavaScript file exports is found by js2's own flow, not by TypeScript's inference"
status: done
completed: 2026-12-27
created: 2026-12-26
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [8932, 8980, 9156, 9554, 9782, 9788, 9818]
oracle-ratchet-allow:
  # 2026-12-27: the type of a function that an export hands out goes to the export's reader as it is. Issue 10009 answers it without TypeScript.
  - src/ir-option/export-types.ts
---

# #9876 — Exports of JavaScript files without TypeScript's inference

## Problem

Before `compile` translates a program, it asks TypeScript what each exported function takes and returns. Where only numbers
and Booleans cross, JavaScript calls the function directly; otherwise the value bridge (about 140 KB) carries the values.
For a JavaScript file that is the last large question to TypeScript's inference, which the project wants to do without
(#9554). It also guesses wrong: `let b = [1]; b = ["x"]; return b[0];` is a number to it, and JavaScript got NaN.

Taking every inferred result for unknown is no way out: `export function f() { return 5; }` has 136 bytes and would
get the bridge.

## Implementation Plan

- `src/ir-option/export-types.ts` answers for the functions of JavaScript files. It asks the object flow that types the
  program's values, over all modules together, only where the parameters are numbers and Booleans by their JSDoc, or
  there are none: nowhere else does the answer change the call. For Acorn that is never, so its flow does not run twice.
- `callableExports` takes these answers as `ExportTypes`; the checker's own are the other implementation, for TypeScript
  files and the older bridge. `result-types.ts` (#9156), which distrusts the checker's guess, is then for TypeScript files:
  the flow knows whether the number it found is the only answer.
- A number that may be missing (`return queue.shift()`) crosses without the bridge too: the wrapper of the export notes
  whether its last answer was `undefined`, and `wrapExports` asks for the note only after NaN. The module's own export, and a
  build without the bridge, still answer NaN.
- A parameter counts as a number or Boolean wherever the checker reads its JSDoc as one. That is what a call passes: a
  store in the parameter is another matter, which the flow sees.
- A program that throws an object literal or an array keeps the bridge, which alone carries one to JavaScript.
- Where the modules cannot be analysed together (they import each other, or call `import()`), nothing is certain: the
  bridge carries the result, and a build without it takes the checker's guess.
- A function that returns a function is still left out with a warning: its text shows that.
- Acceptance: functions whose only answers are numbers keep their size, no wrong value with the bridge, no second analysis
  for Acorn, one place that decides the type of a result and what else it may be.

## Result

- 624 exports of 265 files of npm packages, compared on 2026-12-26: 606 are described as before. 8 of the others return
  strings or typed arrays, which the bridge carries by their value; 6 return a function by a way their text does not show,
  so a call now throws an error that says so; one returns `undefined` first and an object later, which TypeScript missed;
  3 have an additional form for numbers.
- A function of a number array that returns an element now gives JavaScript `undefined` for a missing one, not NaN. The
  note costs under 1 KB.
- About 300 exports in three settings (WasmGC, linear memory, no bridge), compared with Node and with the code before: no
  answer that was right for the documented types is wrong or missing now.
- A caller that breaks the JSDoc of a function that may return no number (`f("a")` for `{number}`) now gets a number, as it
  did from functions that always return one. Such a function had the bridge before.
- Left for later: the checker still gives the signature of an export that is no function literal (`export const f = compose(a, b)`), and what
  a JSDoc type means.
- Known on main too: without the bridge, JavaScript gets a Boolean result as 1 or 0.
