---
id: 9222
title: "Prepared path: eval texts that store into a strict script's variables, invalid texts in modules, and eval++"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9143, 9221]
related: [9071, 9075]
---

# Stores of `eval` texts, invalid texts in modules, `eval++`

## Problem

After #9221 a run on 2026-12-25 of the open test262 files that name `eval` (standalone, IR path) still failed on:

- `"use strict"; var initial; (0, eval)("initial = f; function f() {}")`: the text runs as a `Function` text (#9143), and
  a store of such a text into the script's `var` left the program's plans without a value for it (8 files);
- `eval("export default 1")` in a module: only a Script threw the SyntaxError of an invalid text (5 files);
- `++eval` and `eval = 1` next to test262's helper code, which has a direct `eval` (5 files).

## Implementation Plan

- `script-stores.ts` (new): a plain or compound store of the text into a name the script declares becomes a call of a
  function that the script's start gets (`atScript`), so the program sees the store as its own code's. Stores in a
  `with` body, in a function or class of the text (its `toString` would show the call) and of an unnamed function stay.
- `literal-dynamic-code.ts`: a module's invalid texts are recorded as a Script's are.
- `script-var-properties.ts`: a compound assignment or an update of a global function's name makes the name its property,
  as a plain assignment does. It still creates none for another name.
- `script-property-reference.ts`: a strict compound assignment throws once its right side has deleted the property.
- `global-function-values.ts`: a direct `eval` no longer keeps `eval` from being that property. Its call checks the
  property where it runs (#9071), or is refused or aborts there, so the exclusion protected nothing.

Quality criterion: the operator tests of `binding-writes.ts` serve every place (`name-writes.ts` had a copy), no second list of assignment operators, and one rule for the names of global functions.

## Result

- Review with 154 programs against Node found two wrong answers: a variable named `value` was never stored into, and
  `isNaN += …` in strict code created a property that its right side had deleted. Both are repaired, the second for every
  global property (it was there before).
- test262 on the IR path, 2026-12-25, `standalone`: 17 files pass now (7 stores, 5 texts in modules, 5 writes of `eval`). 926
  control files that passed before all pass.

## Left out

- `a++` and `a ||= v` in such a text, a store of an unnamed function, in a `with` body, or in a function of the text, and a
  destructuring target: the call is refused or aborts, as before.
