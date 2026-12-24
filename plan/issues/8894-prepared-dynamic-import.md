---
id: 8894
title: "Prepared path: import() of the program's own modules"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
related: [8162, 8569, 8722, 8828, 7487]
loc-budget-allow:
  # 2026-12-24: the resolver field and the one arm of lowerCall that asks it; the lowering is in import-call-lowering.ts.
  - src/ir/from-ast.ts
  # 2026-12-24: threads the program's import() calls to the plans that ask them; the analysis is in dynamic-imports.ts.
  - src/ir/prepared-program/program-source.ts
  # 2026-12-24: one pipeline input, the modules beside a single-source program.
  - src/compiler.ts
---

# `import()` on the Prepared path

`import(specifier)` had no lowering on the Prepared path, so every program that holds one was refused.

## Measured

- Base: the daily run of all of test262 on the IR path, main `cbb0964c`, 2026-12-24. 442 files fail for want of
  `import()`, nearly all in `language/expressions/dynamic-import/`.
- A module that `import()` loads was not even supplied: the runner recorded such fixtures "separately because the
  standalone backend cannot host `import()`".

## Implementation Plan

A program holds every module it can load: HostLoadImportedModule knows the supplied sources and no others.

- **Which modules** (`src/ir/modules/dynamic-imports.ts`, new). The `import()` calls of each source and the modules they
  name; where a specifier is computed, every module, under its canonical relative spelling. A module that the entry does
  not request is _deferred_: startup does not run it, the first import of it does. The walk is the one of
  `module-evaluation-order.ts`, made generic, and not a second one.
- **The call** (`src/ir/modules/import-call-lowering.ts`, new). `import(a, b)` calls one shared function per source, for a
  specifier is relative to its source. That function is a coroutine, as an async function's body is: it converts the
  specifier, checks the options (`import-attributes.ts`, new) and waits for one job, then evaluates the module and answers
  its namespace object. Each throw rejects the promise. The functions are lifted as the other shared functions are
  (`shared-functions.ts`), so they exist once and only where a program has an `import()`.
- **The state of a module.** The home of its namespace object (#8162) holds it: nothing before the evaluation; the
  namespace while and after it runs; after a throw an object with the error, which the next import throws again. No second
  global for each module.
- **A module that cannot be linked** (`src/test262/prepared-importable-modules.ts`, new). An `import()` of it rejects with a
  SyntaxError when it runs, where a static import refuses the program. The front door asks the gates and the link check
  (`unlinkedName`, taken out of the refusals) for each such module and puts `throw new SyntaxError(…)` in its place.
- **Supplying the modules.** The runner's fixture graph follows what dynamic fixtures import in turn, and takes each
  fixture a source spells where a specifier is computed. The three copies of the graph's hand-over in
  `tests/test262-shared.ts` become one.
- **Early errors.** A module with an escaped export name (`export { x as \u03bc }`) was refused as an "escaped keyword". The
  parser reports escaped `as`, `from` and `default` itself. What else that check caught by accident has its own checks
  now (`src/compiler/early-errors/module-names.ts`): a reserved word as a local name, a repeated import attribute, an export name with an unpaired surrogate.
- **Code quality.** One concern per new file, none over 160 lines; the export resolution, the evaluation order, the
  namespace objects and the coroutine start are reused; from-ast gets one arm.

Acceptance: the programs of `tests/issue-8894-prepared-dynamic-import.test.ts` print what Node prints; no file that
passes on the base stops passing; the 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes. One kind of
program without `import()` changes on purpose: the modules beside an entry compiled with the Script goal are strict now.

## Result

Of the 442 files, 378 pass (2026-12-24, on main `94ce923c9` plus this change).

## Left out

Refused by name or failing as before:

- A deferred module that awaits, and a module that another awaits (5 files): evaluation has to wait for it.
- `Function("return this;")()` in an imported module (20 files): a literal `Function` text is certified only in the
  entry. Belongs to the work on `eval` and `Function` texts.
- `globalThis` as a name in a module (5), `with` (5).
- `export default (function () {})` and the class form (8): no importer can read such a binding on this path yet, also
  not a static one.
- `import()` in the text of an `eval` or `Function` (1): its specifier is looked up beside the text, not beside the entry.
- `import()` of the Script entry itself (3): it would need to run again as a module.
- Modules on an import cycle that only an `import()` reaches: their namespaces have no home. Once they do, the refusal of
  early reads must ask each order in which such a cycle can start.
- A computed specifier finds a module by its canonical relative spelling only: `var s = "././a.mjs"; import(s)` rejects.
- `import.defer`, `import.source`, JSON and text modules: proposals or no host support.
