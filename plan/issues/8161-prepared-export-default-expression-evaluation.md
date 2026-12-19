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

Found in the #8093 review (2026-12-19). #8093 gives an `export default <expression>` a `*default*` home, evaluated
at its statement, only when an importer reads it and its module imports nothing (a leaf, so no read can precede the
statement). Every other one is not evaluated, so #8093 refuses the program instead of dropping its effects
(`droppedDefaultExport` in `src/ir/module-init.ts`, unless the expression is inert: a literal, a function or arrow
expression, or an initialized name).

Measured on the #8093 branch (main `b4e8d25a71` + #8093, Node 24, 2026-12-19), probes in `.tmp/rv/`:

| program | Node | branch |
|---|---|---|
| `let c = 0; export function get() { return c; } export default (c = 5);`, driver reads `get()` | 8 | refused (before #8093: 3, a wrong answer) |
| `mid.mjs`: `import { k } from "./pkg.mjs"; export default k + 1;`, driver reads `ns.default` | 8 | refused |
| `other.mjs`: `import d from "./pkg.mjs"; export const e = d + 1;` (pkg a leaf) | 10 | refused at lowering: `module binding 'e' initializer is dynamic but its global is f64 in <module-init>` (base: `identifier "d" is not in scope in <module-init>`) |

## Scope

- Evaluate an unread `export default <expression>` in the module-init as an expression statement.
- A non-leaf module's `*default*` home needs a TDZ slot (an import cycle can read it before its statement), as #7842
  gives a class binding.
- An importer's binding initialized from a dynamic `*default*` home needs a dynamic home, not the checker's `number`
  (the third row is a lowering-time refusal, which should be a select-time one or an answer).
- An expression with `await` needs top-level await in the module-init; one that defines a function or class is owned by
  the statement's `export-assignment` support unit.

## Acceptance

Each row equals Node; no test262 pass → not-pass in `language/module-code`, `language/import`, `language/export`.
