---
id: 8161
title: "Prepared path: evaluate every `export default <expression>`, not only a leaf module's read one"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: fix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# Evaluate every `export default <expression>` on the Prepared path

Found in the #8093 review (2026-12-19). #8093 gives an `export default <expression>` a `*default*` home, evaluated at
its statement, only when an importer reads it, its module imports nothing (a leaf) and the module-init can evaluate it
(it defines no function or class and awaits nothing: `isModuleInitDefaultExport` in `src/ir/module-init.ts`). That
home has no TDZ slot, so a read from a module on an import cycle refuses: an import cycle elsewhere can run the reader
before the leaf. Every other `export default <expression>` is not evaluated. #8093 refuses the program instead of
dropping its effects or its throw (`refuseDroppedDefaultExport` in `src/ir/prepared-import-refusals.ts`), unless the
expression is inert: a literal, a function or arrow expression, an array or object literal of inert values, or a name
initialized by then (a `var`, a function, a declaration of its module before the statement, a namespace import, or an
import of a function declaration). An expression with `await` is not refused (refusing it turned 12 test262
top-level-await syntax passes into compile errors) and is dropped: a wrong answer when its evaluation is observable.

Measured on the #8093 branch after its round 2 (main `62090600b0` + #8093, Node 24, 2026-12-19), probes `.tmp/rv2/`:

| program | Node | branch |
|---|---|---|
| `let c = 0; export function get() { return c; } export default (c = 5);`, driver reads `get()` | 8 | refused (main: 3) |
| `export default (() => { c = 5; return 1; })();` (same driver) | 8 | refused |
| `mid.mjs`: `import { k } from "./pkg.mjs"; export default k + 1;`, driver reads `ns.default` | 8 | refused |
| `import "./b.mjs"; export let y = 1;` / `b.mjs`: `import { y } from "./a.mjs"; export default y;` | ReferenceError | refused (main: 3) |
| `other.mjs`: `import d from "./pkg.mjs"; export const e = d + 1;` (`pkg`: `export default 6`) | 10 | refused at lowering: `module binding 'e' initializer is dynamic but its global is f64 in <module-init>` |
| `export default d` read from a module on an import cycle (`.tmp/rv2/c4.mts`) | -97 | refused |

## Implementation Plan

- **Module.** `src/ir/module-init.ts` (`preparedModuleInitPopulations`): every `export default <expression>` joins the
  Prepared module-init population; one with no reader is lowered as an expression statement, one with a reader stores
  into its `*default*` home (`lowerDefaultExport` in from-ast, unchanged).
- **TDZ.** A `*default*` home gets a TDZ slot through the startup binding's lexical flag, as #7842 gives a class
  binding (`declarationValueBindings` in `function-declaration-values.ts`); the read then checks it, and the import-cycle
  refusal for `*default*` reads (`holdsNoTdzSlot` in `prepared-import-refusals.ts`) is deleted. Non-leaf modules then
  get the same home (drop the leaf filter for `ExportAssignment` in `declarationsReadAsValues`).
- **Importer initializer.** An importer's top-level binding initialized from a dynamic home gets a dynamic home
  (`irOwnedScriptVarHome`), so the last row is an answer, or a select-time refusal, not a lowering one.
- **Out of scope here:** `await` (needs top-level await in the module-init, its own issue) and a function or class
  defined in the expression (owned by the statement's `export-assignment` support unit).
- **Reuse / removed:** reuses the value-declaration home and the startup binding flags; removes
  `refuseDroppedDefaultExport` and its inertness rule once every non-`await` statement is evaluated.
- **Code-quality acceptance:** no second evaluation path for `export default` (the module-init population and
  `lowerDefaultExport` stay the only ones); no new special case in from-ast.

## Acceptance

Each row equals Node; no test262 pass → not-pass in `language/module-code`, `language/import`, `language/export`;
`check:prepared-bytes` unchanged for programs without `export default <expression>`.
