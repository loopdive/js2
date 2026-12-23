---
id: 8162
title: "Prepared path: a namespace import read as a value (the module namespace object)"
status: done
created: 2026-12-19
updated: 2026-12-23
completed: 2026-12-23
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
# 2026-12-22 (#8162): +10 lines, one contract row and the operand of one row, in the table that holds every such row.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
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

Census of 2026-12-22, main `fa8a250c62` + #8569, Prepared path, standalone, compiled as the CI worker does: of the 151
failing positive files of `language/{module-code,import,export}` 10 pass. 24 stop at a namespace import read as a value,
and 45 of the 151 have "namespace" in their name.

## Implementation Plan

- **Object.** An ordinary null-prototype, non-extensible object made in the module's module-init, before its first
  statement, and kept in a home bound to the module's `*namespace*`. Each export, in code unit order, is an accessor
  entry whose getter reads the export's home and throws while it is uninitialized. An ordinary object with such entries
  already answers [[Get]], [[Set]], [[Delete]], [[HasProperty]], [[OwnPropertyKeys]] and [[SetPrototypeOf]] as §10.4.6
  asks.
- **Runtime.** What an accessor entry answers differently is [[GetOwnProperty]] (a writable data property) and
  [[DefineOwnProperty]] (compares with that). A mark in the entry's flags (`moduleBinding`) selects both, in one new body
  module `src/runtime/wasmgc/values/module-namespace-bodies.ts`. The bodies hold that code only when the program calls
  the new contract `js.object.bind-export`, so every other program keeps its bytes.
- **IR.** `src/ir/modules/module-namespace-objects.ts` makes the object. `ModuleExports` gets the export names
  (`exportedNames`), resolves a namespace (`export * as ns`, `export { ns }`) to its module, and says which uses of `ns`
  need the object (`readsNamespaceObject`). The home is one more `ValueDeclaration`. `ns.x` keeps its direct read.
- **TDZ.** The `*default*` home gets a TDZ slot, since a module that imports itself may read it early.
- **Local re-exports.** `export { x }` of an imported `x` is an indirect export, planned as `export … from` is.
- **Reuse / removed:** the value-declaration homes, `liftFunction`, the accessor entries and calls of the realm; the TDZ
  check of a module binding becomes one shared helper (`emitInitializedCheck`). Removes four refusals of
  `prepared-import-refusals.ts`.
- **Writes.** A write to an import throws the TypeError a write to a `const` does: `immutableBindingOf`
  (`src/ir/bindings/const-binding-writes.ts`) counts an import as one. Its refusal in `prepared-import-refusals.ts` goes.
- **Test runner.** The fixture graph missed `import* as ns from "./self.js"` (no space), so four tests were compiled
  without their own module edge.
- **Code-quality acceptance:** the namespace object is one module with one maker; `ns.x` keeps its direct home read
  (no detour through the object); no second export-name enumeration beside `module-export-resolution.ts`.

## Acceptance

Each row above equals Node or refuses by name; no test262 pass → not-pass in `language/module-code`,
`language/import`, `language/export`; a program without a namespace object keeps its bytes.

## Limits

- The object of a module that runs no top-level code refuses by name: it has no module-init to make the object in.
- `ns.f()` where `f` reads `this`, or where the call has no direct-call plan, still refuses.
- Modules on an import cycle keep #8569's refusal.
- The namespace of a module that exports an array index beside another name refuses: the ordinary object would list the
  index first, not in code unit order.

## Result

Census of 2026-12-23, Prepared path, standalone, compiled as the CI worker does (a `flags: [module]` test is compiled
with `inferModuleStrictArguments: true`, which the census script did not pass before), on main `4d55a254a3` + #8569:

| files | before | after |
|---|---|---|
| 151 positive files of `language/{module-code,import,export}` that failed on 2026-12-22 | 7 pass | 45 pass |

Of the 45, 29 are in `module-code/namespace/` and 4 write to an import. No file lost its pass, there or among 254 module controls (33 passing,
221 negative). Four files now compile and stop at run time, at a realm part that is not modelled yet: the `__proto__`
accessor, and `Reflect.setPrototypeOf` as a value (two files), and a presence test of an unpopulated realm property.

The literal `Function("return this;")` of `harness/fnGlobalObject.js` is refused in a module (10 of the files): the
literal dynamic-code lane takes a Script only. That gap was hidden by the census option.

**What a program with such an object holds.** The object is made in lowering, so no syntax tells the realm of it.
`source-dynamic-contracts.ts` says it once (`ProgramLane.moduleNamespaces`): the realm then holds Object.prototype's
methods, where a conversion looks for what the object lacks (a TypeError, no `[object Object]`), and symbols, since a
key of the object is one.

**Simplified in the touched code.** The names an import binds came from four walks and come from one
(`importedNames`). Object.prototype.toString reads a live `@@toStringTag` the same way for every object, where it
aborted for a program's own (#7934's test asserts the answer now). `programModuleOf` is what the select refusals need
of the export resolver.

**Limits.** `Reflect.defineProperty` on the object and `||=`, `&&=`, `??=` as a statement at the top level stay
refused by name, as for any object and any binding.
