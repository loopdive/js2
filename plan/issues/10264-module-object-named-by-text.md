---
id: 10264
title: "A program with `export * as \"text\" from` does not compile"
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

# #10264: a module's object whose name is a text

```js
export * as "All" from "./other.js"; // Cannot read properties of undefined (reading 'flags')
```

`callsInSight` looks for the modules that code takes as an object, because their exports may have calls that no name shows. It asked
the checker for the symbol of the object's name. A name that is a text has none. The full test262 run on main 54cb14dc71
(run 52206910377, 2026-12-28) showed it: `language/module-code/export-expname-from-star-string.js` failed on all three targets.

## Implementation Plan

- `openExports` (`src/ir/functions/calls-in-sight.ts`) asks for the symbol of the module's own text (`from "./other.js"`), which every
  such statement has. The step through the alias is no longer needed.

Acceptance: the test262 file passes on WasmGC, linear memory and native; `tests/issue-10264-module-object-named-by-text.test.ts`.
Quality: one lookup for `import * as`, `export * as` and the entry, with no case for texts.

## Result

As planned. `tests/issue-9065-proven-types.test.ts` and `tests/issue-9270-exported-hints.test.ts` find the same types as before.
