---
id: 8162
title: "Prepared path: a namespace import read as a value (the module namespace object)"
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

# A namespace import read as a value

Found in the #8093 review (2026-12-19). #8093 resolves a namespace import's member read (`ns.x`) and call (`ns.f()`)
to the export's binding. Every other use of a namespace import refuses at planning since #8093's round 2
(`prepared-import-refusals.ts`): there is no module namespace exotic object (§10.4.6).

Measured on the #8093 branch after its round 2 (main `62090600b0` + #8093, Node 24, 2026-12-19), `.tmp/rv2/c8.mts`:

| driver | Node | branch | main `197afd8286` |
|---|---|---|---|
| `Object.keys(ns).length + n` | 6 | refused: namespace import read as a value | preparation overflows the stack |
| `ns["f"]()` | 10 | refused (same) | abort body |
| `ns?.f()`, `ns.f?.()` | 10 | refused: no direct-call plan | abort body |
| `ns.missing === undefined` | 4 | refused: resolves to no binding | abort body |
| `ns.x = 3` in `try` (TypeError) | 2 | refused: writes a namespace member | abort body |
| `ns.t()` where `t` reads `this` | 203 | refused: passes no namespace object as `this` | abort body |
| `const g = ns.f; g()`, `typeof ns.f` | 10, 1 | 10, 1 | abort body |

(An imported function read as a value, `const g = f` and `typeof f`, already answers as Node does on the branch.)

## Implementation Plan

- **Module.** A new `src/ir/module-namespace-objects.ts` beside `class-values.ts`: one namespace object per program
  module that is read as a value, made in that module's module-init after its bindings are created: a null-prototype,
  non-extensible object whose own keys are the module's resolved export names, sorted (`ModuleExports.resolve` over the
  module's export names; an ambiguous name is not a key), each an accessor reading the export's home, and
  `@@toStringTag` `"Module"`.
- **Uses.** A namespace import read as a value reads that object's home. `ns.t()` passes it as `this`; computed and
  optional member access read it; a write or delete throws the TypeError its [[Set]]/[[Delete]] answer in strict code.
- **Reuse / removed:** reuses the dynamic object and accessor machinery of object literals and the value-declaration
  homes; removes the corresponding refusals in `prepared-import-refusals.ts` (value read, unplanned member call, write).
- **Code-quality acceptance:** the namespace object is one module with one maker; `ns.x` keeps its direct home read
  (no detour through the object); no second export-name enumeration beside `module-export-resolution.ts`.

## Acceptance

Each row equals Node; no test262 pass → not-pass in `language/module-code`, `language/import`, `language/export`.
