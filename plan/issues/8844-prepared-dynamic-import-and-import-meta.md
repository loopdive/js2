---
id: 8844
title: "Prepared path: import(), its options, and import.meta"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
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
import-cycles-allow:
  - ir->checker: 8 # 2026-12-23 (#8844): dynamic-imports.ts resolves a specifier with checker/multi-file-paths.ts, which imports only ts-api; no file cycle
---

# `import()` and `import.meta` on the Prepared path

Measured 2026-12-23 on main `6e143a4f4e`, Prepared path, standalone, the 502 positive files of
`language/expressions/{dynamic-import,import.meta}`, `language/import/import-attributes` and
`language/module-code/import-attributes` without the `import.defer` and `import.source` proposals: 23 pass, 455 do not
compile, 24 fail. The first gap is `ImportKeyword` (about 280 files).

It builds on #8722 and on #8162's namespace objects, both on main since 2026-12-24: `import()` answers that object.

## Implementation Plan

The compiler is ahead of time, so the module graph is closed when the program is compiled.

- **Graph** (`src/ir/modules/dynamic-imports.ts`). A literal specifier names one module, or none. Any other specifier is
  resolved at run time against the directory of its module (`src/ir/program/imported-path.ts`) and compared with the paths
  of the program's modules. The import graph is `importGraph` of `module-export-resolution.ts`, as for the cycles. A module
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
- **A module that does not load** (`src/compiler/linked-program.ts`), and one that imports it, is left out of the
  program where only `import()` reaches it. Its import rejects for what is certain: a SyntaxError for a name declared or
  exported twice (`early-errors/module-names.ts`) or one that resolves to no binding or to several, an Error for a static
  import of a file that is not there. Where the parser or another early-error rule reports it, the program is refused.
- **`import.meta`**: one extensible null-prototype object per module, made in the prologue of its module-init.
- **Refused by name**: `import()` of a module that awaits, of one on an import cycle, of the Script entry itself, of one
  whose exports have no home, of one that may not load; `import.meta` asked in any direct form (`import.meta.url`,
  `const { url } = import.meta`, `"url" in import.meta`, `import.meta[k]`) for a member Node defines or a computed one.
- **Reuse:** #8162's namespace object, #8071's promises and jobs, #7363's `called` init. The checks of a namespace read
  are one function for `import * as ns` and `import()`.
- **Code-quality acceptance:** one line of dispatch per syntax form in `from-ast.ts`, no change of the startup adapter,
  no second module evaluation path: an eager module that is also loaded has the same guard.

## Known limits

- A module loads one job after its `import()`. Node reads files first, so code that races an `import()` with other
  promise chains can see another order; the specification leaves that to the host.
- A computed specifier names a module by its path, with or without the extension. It is read as text: no percent
  escape, backslash, query, package or `file:` URL.
- The early-error rules report some valid module files of test262, those with an `await` in a computed class member name among them, so
  a loaded module with one is refused. They do not know a few errors
  (`var [a];`, `for await` outside an async function, `if (1) let` before a line break): such a module evaluates.
- A loaded module that statically imports a package or a built-in (`"fs"`), or a missing file with attributes, is refused.
- An entry that throws still loads the modules whose `import()` it called; Node exits first.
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

Again on 2026-12-24, on this branch merged with main (`50c83a4bcd`), against a clean worktree of that main:

| List | Main `ef4490b73e` | With this change |
| --- | --- | --- |
| the 502 files above | 43 | 429, none lost |
| 156 files of `language/module-code` and `language/import` | 77 | 77, the same files |
| 150 control files outside the family | 141 | 141, the same files |

What is left in the family is mostly not `import()` itself: `Function` literals beside a module (20), JSON modules (15),
an `await` as the operand of `import()`, `[[DefineOwnProperty]]` of a namespace that answers false.

## Review

Findings of a fresh reviewer on `db2c55de50`, 2026-12-23, each answered with a test in `tests/issue-8844.test.ts`.

1. **A loaded module with an early error ran, or crashed the compiler.** Names declared, imported or exported twice now
   reject with a SyntaxError and evaluate nothing, also in a pattern or against an import. Every other report of
   `detectEarlyErrors` with the Module goal, and every parse error, refuses the program by name before it is prepared:
   `with`, `return`, `delete x`, `010`, `f(q, q)`, `var yield`, `var await`, stray `break` and `continue`, `new.target`,
   `let x = ;`. They do not reject, since some of these rules report valid modules. The rule on escaped keywords no longer reports an
   escaped name (`export { x as \u03bc }`), which would have cost a passing test.
2. **A static import that names no module was dropped.** The module, and what imports it, is left out and its import
   rejects with an Error, for every form of the import. A package or built-in name is refused. Where a graph holds both
   errors, the one Node reads first wins: depth first, in source order.
3. **A computed specifier with `.` or `..` inside rejected.** It is resolved at run time, from the importing module's
   directory.
4. **`import.meta` answered `undefined` in some forms.** Destructuring, `in`, a computed key, spread and `for-in` are
   refused like `import.meta.url`; a static key Node does not define is answered.
5. **An entry that throws still loads its modules.** Under known limits.
6. **Two import graphs.** `importGraph` and `reachable` are the one builder, and `moduleRequests` (#8828) the one answer
   to which statements request a module. An evaluation calls the inits of the modules it requests depth first in source
   order, as `moduleEvaluationOrder` does at startup; a test runs one graph both ways.
