---
id: 8162
title: "Prepared path: a namespace import or an imported function read as a value"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: l
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# A namespace import or an imported function read as a value

Found in the #8093 review (2026-12-19). #8093 resolves a namespace import's member read (`ns.x`) and call (`ns.f()`)
to the export's binding. Every other use of a namespace import, and an imported function declaration read as a value,
still refuses: there is no module namespace exotic object (§10.4.6) and no function value home for an imported
declaration.

Measured on the #8093 branch (main `b4e8d25a71` + #8093, Node 24, 2026-12-19):

| driver | Node | branch |
|---|---|---|
| `Object.keys(ns).length` | equals Node's count | abort-body: `identifier "ns" is not in scope`; on main `197afd8286` (base and branch alike) preparation overflows the stack (`Maximum call stack size exceeded`, an invariant error, not a refusal) |
| `const g = ns.f; g()` | 10 | abort-body: `identifier "ns" is not in scope` |
| `import { f }`, `const g = f; g()` | 10 | abort-body: `identifier "f" is not in scope` |
| `ns["f"]()`, `ns?.f()`, `ns.missing`, `ns.x = 3` (TypeError) | 10, 10, 4, 2 | abort-body |
| `ns.t()` where `t` reads `this` (the namespace object) | 203 | refused at planning: `passes no namespace object as its 'this'` |
| `typeof f` / `typeof ns.run` of an imported function | `"function"` | refused (webpack's and jest's npm-compat drivers need it) |

## Scope

- A namespace object value: a frozen, null-prototype object whose own keys are the module's resolved export names
  (sorted), each a live getter of the export's home (`resolveExport` in `src/ir/module-export-resolution.ts` answers
  the names), `@@toStringTag` `"Module"`.
- With it, `ns.t()` passes the namespace object as `this`, and computed and optional member access read it.
- An imported function declaration read as a value gets the function value home a local one gets
  (`declarationsReadAsValues` already records the read).

## Acceptance

Each row equals Node.
