---
id: 8093
title: "Prepared path: a default or namespace import binding is not in scope inside a function body"
status: done
created: 2026-12-16
updated: 2026-12-19
completed: 2026-12-19
assignee: claude/benchmarks-ir-only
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
loc-budget-allow:
  # 2026-12-19 (#8093): src/ir/from-ast.ts +34 lines. Each arm sits beside its siblings and reuses from-ast-private
  # helpers: the `export default` statement arm next to the class statement arm in `lowerStmt` (one line, via
  # `lowerDefaultExport` and `lowerCarrierOperand`), the namespace member read in `lowerExprUnchecked`'s property
  # dispatch (via `lowerResolvedModuleBindingRead`), and the planned member call through the direct-call lowering,
  # extracted from `lowerCall` into `lowerDirectCall` so the call-by-name arm, the expression-position member arm and
  # the statement-position member arm share it. Moving them out would need a host of callbacks into from-ast.
  - src/ir/from-ast.ts
  # 2026-12-19 (#8093 review finding 2): src/ir/program-source.ts +5 lines. The driver computes the Prepared module-init
  # statements once (`preparedModuleInitPopulations`) and hands the one map to the startup proof, the direct-call
  # planner and the lowering, and refuses a dropped `export default` there (`refuseDroppedDefaultExport`): two calls,
  # an import and two arguments; the logic lives in `module-init.ts`.
  - src/ir/program-source.ts
---

# Default and namespace import bindings inside a Prepared function body

Found in #8054 slice 3 (review finding 4, 2026-12-16). Inside a function body, the Prepared whole-program path
resolves a named import binding (`import { words } from "./pkg.mjs"`, then `words(x)`), but not a default or
namespace import binding. Both are refused at lowering:

```js
import __pkg from "./pkg.mjs";           // or: import * as __pkgNs from "./pkg.mjs";
export function run(iterations) {
  let sum = 0;
  for (let i = 0; i < iterations; i += 1) sum += Number(__pkg.words("a b").length);
  return sum;
}
```

Measured on the #8054 slice 3 branch (main `aecce7f1c2` merged, Node 24, 2026-12-16) with
`compilePreparedBenchmark(..., { target: "standalone" })`, a three-line package that exports `words`, `kebabCase` and a
default object:

- `import __pkg from …`: `abort-body: … body-shape-rejected: ir/from-ast: identifier "__pkg" is not in scope in run`
- `import * as __pkgNs from …`: `… identifier "__pkgNs" is not in scope in run`
- the same call through a named import compiles.

An object built from named imports inside the function (`const ns = { words }`) was refused the same way in the
slice 3 measurements.

## Impact

The npm-compat perf specs of lodash, webpack, moment, jest, stylelint and tailwindcss (`importClause: "__pkg"` or
`"* as __pkgNs"` in `tests/dogfood/npm-compat-perf-specs.mjs`) refuse on this even once their package compiles. The
generator labels such a refusal `driver: …` (`labelDriverShapeRefusal`), so the row does not blame the package.


## Implementation Plan

Measured on main `8fabe15805` (2026-12-18, Node 24) with `compilePreparedBenchmark(typedEntryProgram(...), { target:
"standalone" })` and a `pkg.mjs` beside the driver that exports `words`, `kebabCase` and `export default { words,
kebabCase }`:

| driver | before |
|---|---|
| `import __pkg from …`, `__pkg.words(…)` | `abort-body: … identifier "__pkg" is not in scope in run` |
| `import * as __pkgNs from …`, `__pkgNs.words(…)` | `abort-body: … identifier "__pkgNs" is not in scope in run` |
| `import { words } from …`, `words(…)` | compiles, 6 (Node: 6) |

Root cause, two gaps:

1. **Default import.** `resolveModuleBinding` (`program-source-units.ts`) follows an import alias to the export's
   value declaration and looks its home up in `globalByDeclaration`. A default import of `export default <identifier>`
   reaches that identifier's binding and already works. A default import of `export default <expression>` reaches the
   `ExportAssignment`, which has no home, and the Prepared module-init never evaluates that statement
   (`preparedModuleInitPopulation` left it out).
2. **Namespace import.** The program call graph already plans `ns.f(…)` as a direct call (`bindingForCall`'s namespace
   arm in `program-callable-bindings.ts`), but from-ast lowers a property-access callee as a method call and reads the
   receiver `ns`, which is no binding. A member read `ns.x` has no route at all.

Target structure (no new parallel path):

- **Default.** An imported `export default <expression>` becomes one more value declaration of
  `function-declaration-values.ts`, the mechanism that already gives a leaf module's function and class declarations a
  dynamic home on the startup plan (`declarationsReadAsValues` → `declarationValueBindings` → `declarationValues`). Its
  binding is `*default*` (`valueBindingName` already names it so) and lexical like a class's. Its home is registered in
  `globalByDeclaration` under the `ExportAssignment`, so `resolveModuleBinding` answers the importer's read unchanged.
  `preparedModuleInitPopulations` adds the statement when it has a home, and `lowerStmt` stores its value
  (`lowerCarrierOperand`) into the home, next to the class statement arm. Only a leaf of a module graph gets a home (it
  imports nothing, so no read precedes the statement: the rule a class home follows), and only an expression the
  module-init can evaluate: none that defines a function or class (identity scans that code under the statement's own
  `export-assignment` support unit, not under the module-init) and none with `await`.
- **Namespace.** One export resolution for a namespace member, `src/ir/module-export-resolution.ts`
  (§16.2.1.6.3 ResolveExport over the program's modules: local entries, `export { … } from`, `export *` with its
  ambiguity rule, no `default` through a star). It answers the member's declaration; the TS checker is not asked,
  since for a name two `export *` provide it keeps the first. Its users: the call graph's namespace arm (the resolver
  chooses the callee, the namespace module's alias record still names the binding), the value-read census
  (`declarationsReadAsValues` counts `ns.x` as a read of what it resolves to, so `ns.default` gets its home), the
  direct-call planner (`ns.f(…)` in top-level code and closures, which the call graph does not walk), and from-ast's
  `resolveNamespaceExport`, which only maps the declaration to its home (`globalByDeclaration`). from-ast reads it in
  `lowerExprUnchecked`'s property dispatch through `lowerResolvedModuleBindingRead`, the named-import read. The planned
  `ns.f(…)` call goes through the direct-call lowering, extracted from `lowerCall` into `lowerDirectCall` so the
  call-by-name arm and the member arm share it (expression position in `lowerCall`, statement position in
  `lowerStatementMethodCall`). `activeSourceFileForModule` moves there from `program-callable-bindings.ts`.
- **One module-init population.** `preparedModuleInitPopulations` (`module-init.ts`) computes each source's Prepared
  module-init statements once, from the identity's population and the value declarations; the startup proof
  (`postStartupCallableUnits`), the direct-call planner and the lowering walk that one map, so a call in an
  `export default` expression is planned where it is lowered, and its callee keeps its TDZ checks.
- **Refusals at planning.** `ns.f()` binds `this` to the namespace object, which a direct call has not: the planner
  refuses a namespace member call of a function that reads `this`. An `export default <expression>` without a home
  whose evaluation could be observed refuses (`refuseDroppedDefaultExport`), instead of dropping its effects.
- `programObjects` counts a declaration value as a function object of the program; a `*default*` home is none.

Acceptance: both shapes compile on the Prepared path and return Node's value; regression test
`tests/issue-8093-prepared-import-binding-in-function-body.test.ts`; no pass → not-pass in a test262 IR sample of
`language/module-code`, `language/import`, `language/export` and of ES5; `check:prepared-bytes` unchanged. Code
quality: no new lowering path; the default home reuses the value-declaration mechanism, the namespace member read reuses
the named-import read, the namespace call reuses the direct-call lowering.

## Result

Measured on the branch (main `b4e8d25a71` + this change, Node 24, 2026-12-19), each with `compileMulti` from
`src/test262/test262-prepared-entry.ts` (abort bodies count as refusals):

| driver | before | after (Node) |
|---|---|---|
| `import __pkg from …`, `__pkg.words(…)` | abort-body, `"__pkg" is not in scope` | 6 (6) |
| `import * as __pkgNs from …`, `__pkgNs.words(…)` | abort-body, `"__pkgNs" is not in scope` | 6 (6) |
| `ns.bump(); ns.bump(); ns.counter` (live binding) | abort-body | equals Node |
| `ns.x` of a name two `export *` provide (10 and 20) | abort-body | refused (Node: `undefined`, 4) |
| `ns.default` of `export default 40` / of `let v = 1; export default v; v = 50;` | abort-body | 43 (43) / 4 (4) |
| `ns.f() + ns.k` through `export * from`; `ns.default` through `export { default } from` | abort-body | 27 (27) / 13 (13) |
| `ns.bump(); const v = ns.get();` in top-level code | abort-body | equals Node |
| `export default make();` / `export default { a: f() };`, read through a default import | refused at lowering (`no exact AST-site plan`) | 8 (8) / 9 (9) |
| `ns.t()` where `t` reads `this` | abort-body in `t` | refused at planning |
| unread `export default (c = 5)`, driver reads `c` | 3 (Node 8), a wrong answer | refused |
| `const ns = { words }` in the function, `ns.words(…)` | `method call .words(...) on externref not in slice 4` | unchanged: a separate gap (a function value stored in an object literal) |

npm-compat perf specs (`generate-npm-compat-report.mjs --only <pkg> --perf-only --lane standalone-static`, before and
after identical, measured on the first revision): none reaches the driver, each package refuses in its own code first.

| spec | refusal (before = after) |
|---|---|
| lodash | `ir/from-ast: identifier "Object" is not in scope in <module-init>` |
| moment | `dynamic operation String split with a possible Symbol.split has no Prepared intrinsic` |
| webpack, jest, stylelint, tailwindcss | `complete synchronous numeric or Boolean function declarations are required` |

Checks:

- `tests/issue-8093-prepared-import-binding-in-function-body.test.ts`: 13 tests, each result compared with Node's, or
  the refusal named. (`Object.keys(ns)` overflows the stack in preparation on main `197afd8286`, base and branch
  alike; the test asserts only that it does not compile, #8162.)
- test262 IR, standalone, base `b4e8d25a71` vs branch, both run here: `language/module-code` + `language/import` +
  `language/export` (624 rows): 201 → 201 passes, 0 verdict changes, one error text changed (`eval-export-dflt-expr-in.js` now refuses at
  planning, by the dropped-`export default` rule, instead of at lowering); ES5 sample (every 30th file of the edition, 300 rows): 280 → 280, 0 changes.
  Refusing an unread `export default` that awaits was measured too: it turned 12 passes of
  `module-code/top-level-await/syntax/export-dflt-assign-expr-await-expr-*` into compile errors, so the refusal leaves
  an expression the module-init cannot evaluate to #8161.
  After merging main `197afd8286`, rerun against that base: 624 rows 201 → 201 (0 verdict changes, the same one error
  text), ES5 300 rows 280 → 280 (0 changes).
- `check:prepared-bytes`: all 805 rows identical to base (748 binaries; both logs run here, before and after merging main `197afd8286`). Ordinary-pipeline standalone and wasi binaries of six programs (namespace call
  and read, default import, top-level namespace call, `export *` call, `export default make()`, a class program):
  byte-identical to base.
- `check:ir-fallbacks`: OK. Nearby Prepared tests (19 files: module homes, class values, export carriers,
  callable bindings, namespace calls, module-init order): pass, except three failures that fail identically on base
  (`issue-7833` generators, two `issue-7471` delete cases).

Left open, each with its issue:

- [#8161](8161-prepared-export-default-expression-evaluation.md): evaluate every `export default <expression>`
  (a non-leaf or unread one now refuses; one with `await` is still not evaluated), and an importer's binding
  initialized from a `*default*` home (`module binding 'e' initializer is dynamic but its global is f64`, a refusal at
  lowering, before this change `identifier "d" is not in scope`).
- [#8162](8162-prepared-namespace-object-and-imported-function-values.md): a namespace import as a value
  (`Object.keys(ns)`, `ns["f"]`, `ns?.f()`, `ns.t()` with `this`) and an imported function as a value
  (`const g = ns.f`, `typeof f`).
- [#8163](8163-prepared-default-import-of-export-default-identifier.md): a default import of
  `export default <identifier>` reads the identifier live (Node 4, main and branch 53), a wrong answer on main too.

## Review (fresh context, 2026-12-19): FAIL → findings fixed or rebutted

| # | finding | outcome |
|---|---|---|
| 1 | ambiguous `export *` name read as the first (Node 4, branch 13) | fixed: one export resolution (`module-export-resolution.ts`) for the read, the call graph's namespace arm, the read census and the planner; ambiguous read and call refuse |
| 2 | `export default make()` refused at lowering (planner and lowering walked different populations) | fixed: `preparedModuleInitPopulations` computed once, walked by the startup proof, the planner and the lowering; 8 (8) |
| 3 | `ns.f()` planned as a plain call (`this` undefined, JS: the namespace object) | fixed: refused at planning when the callee reads `this`; test |
| 4a | unread `export default (c = 5)` dropped (Node 8, branch 3) | fixed by a refusal for an expression the module-init could evaluate; an `await` one stays (refusing it loses 12 test262 passes), #8161 |
| 4b | namespace member reads not counted as reads | fixed: `declarationsReadAsValues` counts `ns.x` through the shared resolver; `ns.default` 43 (43); `const g = ns.f` refuses as a named import's `const g = f` does (#8162) |
| 4c | namespace / imported function as a value | #8162 |
| 4d | `ns.f()` in top-level code | fixed: the direct-call planner plans namespace member calls; test |
| 7 | from-ast growth | `lowerStmt` arm is one line; the statement path calls `lowerDirectCall` directly; grant restated (+34) |
| 8 | `IrInvariantError` in `lowerDefaultExport` | kept: `defaultExportHome` is optional on the resolver interface (the ordinary pipeline has none), so a statement in the population without a home is a preparation mismatch, named instead of a `TypeError` |
| 9 | tests | added: ambiguous star (read and call), `export default` call and object, `ns.t()` refusal, `ns.default` snapshot, non-leaf default refusal, unread default refusal, `export *`, `export { default } from`, top-level `ns.f()` |
