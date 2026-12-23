---
id: 8844
title: "Prepared path: import(), its options, and import.meta"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
parent: 8046
depends_on: [8162, 8722]
loc-budget-allow:
  # The dispatch of import() and import.meta: four imports and calls; the lowering is under src/ir/modules/.
  - src/ir/from-ast.ts
  # The modules an import() rejects for, handed on to the preparation.
  - src/compiler.ts
  # The program's dynamic imports handed to the inventory, the contracts and the init plans.
  - src/ir/prepared-program/program-source.ts
---

# `import()` and `import.meta` on the Prepared path

Measured 2026-12-23 on main `6e143a4f4e`, Prepared path, standalone, the 502 positive files of
`language/expressions/{dynamic-import,import.meta}`, `language/import/import-attributes` and
`language/module-code/import-attributes` without the `import.defer` and `import.source` proposals: 23 pass, 455 do not
compile, 24 fail. The first gap is `ImportKeyword` (about 280 files).

Stacked on #8722's branch, which holds #8162's namespace objects: `import()` answers that object.

## Implementation Plan

The compiler is ahead of time, so the module graph is closed when the program is compiled.

- **Graph** (`src/ir/modules/dynamic-imports.ts`). A literal specifier names one module, or none. Any other specifier is
  compared at run time with the relative names of the program's modules, as the importing module spells them. A module
  that only `import()` reaches is *deferred*: startup does not run it.
- **Goal.** A file that `import()` loads is a Module, also without an import or export. The Prepared entry says so to
  `analyzeMultiSource` (`moduleFiles`) for a graph with an `import(`.
- **Evaluation, once** (`src/ir/modules/module-evaluation.ts`). The init of every module that some `import()` can reach
  holds its evaluation's state in an `*evaluation*` home: not started, started, or failed with an error. It first runs
  the inits of the modules it imports, in source order (§16.2.1.6.1.3), then its statements. A second call returns, or
  throws the same error again. A deferred module's init is `called`, as a literal eval's is: its import runs it.
- **`import()`** (`dynamic-import-lowering.ts`) evaluates specifier and options, then calls one helper with them and a
  loader: a closure that picks the module, calls its init and answers its namespace object. The helper
  (`src/ir/program/dynamic-import.ts`) makes the promise, converts the specifier, reads the attributes and enqueues a job
  that calls the loader; what the loader throws rejects. An import never evaluates a module synchronously.
- **A module that does not link** (`src/compiler/linked-program.ts`), and one that imports it, is left out of the
  program where only `import()` reaches it; its import rejects with a SyntaxError. Known are the names that resolve to
  no binding or to several, and a top-level name declared twice.
- **`import.meta`**: one extensible null-prototype object per module, made in the prologue of its module-init.
- **Refused by name**: `import()` of a module that awaits, of one on an import cycle, of the Script entry itself, of one
  whose exports have no home; reads of `import.meta.url` and the other members Node defines.
- **Reuse:** #8162's namespace object, #8071's promises and jobs, #7363's `called` init. The checks of a namespace read
  are one function for `import * as ns` and `import()`.
- **Code-quality acceptance:** one line of dispatch per syntax form in `from-ast.ts`, no change of the startup adapter,
  no second module evaluation path: an eager module that is also loaded has the same guard.

## Known limits

- A module loads one job after its `import()`. Node reads files first, so code that races an `import()` with other
  promise chains can see another order; the specification leaves that to the host.
- A computed specifier matches a module's relative path, with or without the extension, spelled in its shortest form.
- A loaded module with another early error is treated as any JavaScript dependency of the program: refused where the
  early errors are enforced for the graph, else compiled. The early-error rules have false positives, so they are no
  ground to reject an import that Node fulfils.
- `import.meta` holds nothing. A read of a member through an alias answers `undefined`.

## Acceptance

`tests/issue-8844.test.ts` compares each program with Node.

## Results (2026-12-23)

Prepared path, standalone, `scripts/ir-census/prepared-census.mts --harness real --jobs 1`:

| List | Main `6e143a4f4e` | #8722's branch merged | With this change |
| --- | --- | --- | --- |
| the 502 files above | 23 | 23 | 286 |
| 156 files of `language/module-code` and `language/import` | 30 | 66 | 66, the same files |
| 150 control files outside the family | 139 | not measured | 139, the same files |

What is left in the family is not `import()` itself: async function declarations as values and with a body that ends
without `return` (#8401, #8330), async generators (#8386), exported classes (#7842), `Function` literals beside a module.
