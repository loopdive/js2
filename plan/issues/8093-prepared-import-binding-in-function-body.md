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
  # 2026-12-19 (#8093): +30 lines. Each arm sits beside its siblings and reuses from-ast-private helpers: the
  # `export default` statement arm next to the class statement arm in `lowerStmt` (via `lowerCarrierOperand`), the
  # namespace member read in `lowerExprUnchecked`'s property dispatch (via `lowerResolvedModuleBindingRead`), and the
  # namespace member call through the direct-call lowering, extracted from `lowerCall` into `lowerDirectCall` so the
  # call-by-name arm and the member arm share it. Moving them out would need a host of callbacks into from-ast.
  - src/ir/from-ast.ts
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
   (`preparedModuleInitPopulation` leaves it out).
2. **Namespace import.** The program call graph already plans `ns.f(…)` as a direct call (`bindingForCall`'s namespace
   arm in `program-callable-bindings.ts`), but from-ast lowers a property-access callee as a method call and reads the
   receiver `ns`, which is no binding. A member read `ns.x` has no route at all.

Target structure (no new parallel path):

- **Default.** An imported `export default <expression>` becomes one more value declaration of
  `function-declaration-values.ts`, the mechanism that already gives a leaf module's function and class declarations a
  dynamic home on the startup plan (`declarationsReadAsValues` → `declarationValueBindings` → `declarationValues`). Its
  binding is `*default*` (`valueBindingName` already names it so) and lexical like a class's. Its home is registered in
  `globalByDeclaration` under the `ExportAssignment`, so `resolveModuleBinding` answers the importer's read unchanged.
  `preparedModuleInitPopulation` adds the statement when it has a home, and `lowerStmt` stores its value
  (`lowerCarrierOperand`) into the home, next to the class statement arm. Only a leaf of a module graph gets a home (it
  imports nothing, so no read precedes the statement: the rule a class home follows), and only an expression the
  module-init can evaluate: none that defines a function or class (identity scans that code under the statement's own
  `export-assignment` support unit, not under the module-init) and none with `await`.
- **Namespace.** One resolver answer, `resolveNamespaceExport(ns.x)`: `resolveModuleBinding` on the member name when
  the receiver is a namespace import. from-ast reads it in `lowerExprUnchecked`'s property dispatch through
  `lowerResolvedModuleBindingRead`, the named-import read. The planned `ns.f(…)` call goes through the direct-call
  lowering, extracted from `lowerCall` into `lowerDirectCall` so the call-by-name arm and the member arm share it
  (expression position in `lowerCall`, statement position through `lowerStatementMethodCall`).
- `programObjects` counts a declaration value as a function object of the program; a `*default*` home is none.

Acceptance: both shapes compile on the Prepared path and return Node's value; regression test
`tests/issue-8093-prepared-import-binding-in-function-body.test.ts`; no pass → not-pass in a test262 IR sample of
`language/module-code`, `language/import`, `language/export` and of ES5; `check:prepared-bytes` unchanged. Code
quality: no new lowering path; the default home reuses the value-declaration mechanism, the namespace member read reuses
the named-import read, the namespace call reuses the direct-call lowering.

## Result

Measured on the branch (main `8fabe15805` + this change, Node 24, 2026-12-19):

| driver | before | after (Node) |
|---|---|---|
| `import __pkg from …`, `__pkg.words(…)` | abort-body, `"__pkg" is not in scope` | 6 (6) |
| `import * as __pkgNs from …`, `__pkgNs.words(…)` | abort-body, `"__pkgNs" is not in scope` | 6 (6) |
| `ns.bump(); ns.bump(); ns.counter` (live binding) | abort-body | equals Node |
| `const ns = { words }` in the function, `ns.words(…)` | `method call .words(...) on externref not in slice 4` | unchanged: a separate gap (a function value stored in an object literal) |

npm-compat perf specs (`generate-npm-compat-report.mjs --only <pkg> --perf-only --lane standalone-static`, before and
after identical): none reaches the driver, each package refuses in its own code first.

| spec | refusal (before = after) |
|---|---|
| lodash | `ir/from-ast: identifier "Object" is not in scope in <module-init>` |
| moment | `dynamic operation String split with a possible Symbol.split has no Prepared intrinsic` |
| webpack, jest, stylelint, tailwindcss | `complete synchronous numeric or Boolean function declarations are required` |

Checks:

- `tests/issue-8093-prepared-import-binding-in-function-body.test.ts`: 5 tests, each result compared with Node's.
- test262 IR, standalone, base vs branch: `language/module-code` + `language/import` + `language/export` (624 rows):
  201 → 201 passes, 0 verdict or error-text changes; ES5 sample (every 30th file of the edition, 300 rows):
  280 → 280, 0 changes.
- `check:prepared-bytes`: all 805 rows identical to base. Ordinary-pipeline standalone and wasi binaries of a
  namespace-call and a default-import program: byte-identical to base.
- `check:ir-fallbacks`: OK. Nearby Prepared tests (module homes, class values, export carriers, callable bindings):
  pass, except three failures that fail identically on base (`issue-7833` generators, two `issue-7471` delete cases).

Left open:

- An `export default <expression>` that no importer reads, or that is not in a leaf module, is still not evaluated on
  the Prepared path, so its side effects are dropped (`let c = 0; … export default (c = 5);` answers 0, Node 5).
  Evaluating every one was tried: it turns 12 test262 `module-code/top-level-await/syntax/export-dflt-assign-expr-
  await-expr-*` passes into compile errors (the module-init has no top-level await), so it needs its own issue.
- A default expression that defines a function or class (`export default { f: () => 1 }`) gets no home: identity owns
  that code under the statement's `export-assignment` support unit.
- A namespace import read as a value (`Object.keys(ns)`, passing `ns`) still refuses: there is no namespace object.
- A function declaration read as a value through an import (`typeof f`, `typeof ns.run`) still refuses, for named and
  default imports alike (webpack's and jest's driver operations need it).
