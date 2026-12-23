---
id: 8165
title: "Prepared path: a named import of a leaf's `let` reads it before the leaf runs, through an import cycle elsewhere"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: fix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# A named import of a leaf's `let` read before the leaf runs

Found in the #8093 second review (2026-12-19). A wrong answer on main, before and after #8093.

```js
// bench.mjs
import "./r.mjs"; import { v } from "./a.mjs";
export function run(n) { return v + n; }
// r.mjs: imports a first, then the leaf
import "./a.mjs"; import { k } from "./l.mjs";
export function g() { return k; }
// a.mjs: on a cycle with r, calls g before l has run
import { g } from "./r.mjs";
export let v = 0;
function safe() { try { g(); v = 2; } catch (e) { v = -100; } }
safe();
// l.mjs
export let k = 40;
```

`run(3)`: Node -97 (`k` is in its TDZ when `a` calls `g`); main `197afd8286` and the #8093 branch 5
(`.tmp/rv2/c4.mts` `named-let-tdz-cycle`).

Root cause: `irOwnedScriptVarHome` (`src/ir/module-binding-script-var-home.ts`, the #7715 leaf rule, `ownsStartup`)
gives a leaf's `let`/`const` a home with no TDZ slot, on the premise that a leaf's initializer runs before any
importer can call back into it. An import cycle among other modules breaks that premise: a module on the cycle can run
an importer's function before the leaf. #8093 refuses the namespace and default reads of such a home from a module
whose code may run before its imports (`prepared-import-refusals.ts`), but not the named import. Round 3 of the #8093
review showed the reader need not be on the cycle: a module the cycle imports has its functions from link time, so a
cycle module that runs first can call them (`.tmp/rv3/r1.mts` `offcycle-reader-named-let`: Node -97, branch 5).

## Implementation Plan

- **Module.** `src/ir/prepared-import-refusals.ts`: extend the import-cycle rule (`holdsNoTdzSlot` +
  `ModuleExports.mayRunBeforeItsImports`: a module on an import cycle or imported from one) to a named import's read,
  so a read of a leaf's non-function binding from such a module refuses at planning. Measure the test262 module-code sample for passes this refuses first.
- **Better, if the measurement shows losses:** give the leaf home its TDZ slot when any importer lies on a cycle
  (`ownsStartup` asks `ModuleExports.mayRunBeforeItsImports` of the importers), so the read checks it instead of refusing.
- **Reuse / removed:** reuses the cycle census of `module-export-resolution.ts`; no second cycle computation.
- **Code-quality acceptance:** one predicate for "a home with no TDZ slot", asked by both the refusal and the home
  choice.

## Acceptance

The program answers -97 or refuses; no test262 pass → not-pass in `language/module-code`, `language/import`,
`language/export`.
