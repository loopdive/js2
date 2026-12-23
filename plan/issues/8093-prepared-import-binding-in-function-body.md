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
  # 2026-12-19 (#8093): src/ir/from-ast.ts +33 lines. Each arm sits beside its siblings and reuses from-ast-private
  # helpers: the `export default` statement arm next to the class statement arm in `lowerStmt` (one line, via
  # `lowerDefaultExport` and `lowerCarrierOperand`), the namespace member read in `lowerExprUnchecked`'s property
  # dispatch (via `lowerResolvedModuleBindingRead`), and the planned member call through the direct-call lowering,
  # extracted from `lowerCall` into `lowerDirectCall` so the call-by-name arm, the expression-position member arm and
  # the statement-position member arm share it. Moving them out would need a host of callbacks into from-ast.
  - src/ir/from-ast.ts
  # 2026-12-19 (#8093 review rounds 1 and 2): src/ir/program-source.ts +11 lines. The driver builds the program's export
  # resolution once (`createModuleExports`) and the Prepared module-init statements once (`preparedModuleInitPopulations`),
  # hands both to the contracts, the direct-call planner and the lowering plan, and asks the import refusals over that
  # plan (`refuseUnloweredImports(units, diagnostic)`): three imports, two constants, four plan fields and one call; the
  # logic lives in `module-export-resolution.ts` and `prepared-import-refusals.ts`.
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
  (`lowerCarrierOperand`) into the home, next to the class statement arm. Only a leaf of a module graph gets a home. The home has
  no TDZ slot, and an import cycle elsewhere can run a reader before the leaf (review round 2): a read from a module
  on an import cycle refuses at planning (`prepared-import-refusals.ts`). Only an expression the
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

### Round 2 (second review, 2026-12-19): target structure

A refusal is always acceptable, a wrong answer never, and an abort body (a unit claimed, then thrown at lowering)
becomes a planning refusal. The fix refuses; it adds no semantics.

- **`src/ir/module-export-resolution.ts`** becomes the program's one export-resolution object, `createModuleExports`,
  built once per program (one source set, `resolve` memoized per module and name) and handed to its users: the value-read
  census, the direct-call planner, the lowering plan and the refusals. The call graph builds its own from its input
  (its tests build the graph alone). It answers a resolution with its reason (`missing`, `ambiguous`, `unmodelled`),
  the module a specifier names (`moduleOf`, which reuses `symbolAt`, now exported from here instead of the call graph's
  private copy), an import binding's resolution, and whether a module lies on an import cycle (`onImportCycle`).
- **`resolveNamespaceMemberFunctionTarget`** (`src/ir/imported-functions.ts`, beside `resolveImportedFunctionTarget`):
  the call `ns.f(…)` makes, asked by both the call graph's namespace arm and the direct-call planner, replacing the
  planner's private `namespaceMemberTarget`.
- **`src/ir/prepared-import-refusals.ts`** (new, beside `prepared-class-refusals.ts`): every Prepared import refusal,
  asked once over the lowering plan before any body. The dropped-`export default` refusal and its inertness rule move
  here from `module-init.ts`, which keeps only the populations. Added: an ambiguous named import; a namespace member
  write, update or delete; a member that resolves to no binding; a member call with no direct-call plan; a namespace
  import read as a value; a read with no home; a read with no TDZ slot from a module on an import cycle; a default
  import of a written `export default <identifier>`; any unread `export default` that is not inert (function and class
  expressions included), with an imported name inert only when it is a namespace import or an imported function, and a
  `var` inert wherever it is declared.
- from-ast loses the cast and narrating comment in `lowerStatementMethodCall`: it takes the member callee its callers
  already narrowed.

Code-quality acceptance: one resolver object instead of four `new Set(sourceFiles)` and an unmemoized recursion; no
duplicate of `symbolAt` or of the namespace member target; refusal policy in one refusal module; no `includes` scan.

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
  `export default <identifier>` reads the identifier live (Node 4, main 53). Since round 2 the branch refuses it when
  the binding is written; #8163 routes the read to the `*default*` home.
- [#8164](8164-module-export-resolution-single-owner.md): fold the call graph's `finalChooseExportAlias` and the
  checker-alias reads of named and default imports into `module-export-resolution.ts`.
- [#8165](8165-prepared-named-import-leaf-binding-tdz-across-cycle.md): a named import of a leaf's `let` read before
  the leaf runs, through an import cycle elsewhere (Node -97, main and branch 5), a wrong answer on main too.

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

## Round 2 result (second review, 2026-12-19)

Measured on the branch after merging main `d7991061f7` (Node 24), each case of the review's probes
`.tmp/rv2/c1.mts`–`c7.mts` (and `c8.mts`, the #8162 rows) through `compileMulti` (`.tmp/rv2/h.mts`); base is the
review's `.tmp/rv2/hb.mts` on main `197afd8286`.

| case | Node | base | before round 2 | after |
|---|---|---|---|---|
| c4 `leaf-default-tdz-cycle` (and `-top`) | -97 | abort | 5 (wrong) | refused: read in a module on an import cycle |
| c4 `leaf-default-tdz-cycle-ns` (and `-top`) | -97 | abort | 5 (wrong) | refused (same) |
| c4 `ns-let-tdz-cycle` (and `-top`) | -97 | abort | 5 (wrong) | refused (same) |
| c4 `named-let-tdz-cycle` | -97 | 5 | 5 | 5: pre-existing, not this PR's (#8165) |
| c1/c2 `dflt-alias-tdz-cycle` | ReferenceError | 3 | 3 (wrong) | refused: dropped `export default` (an import of a `let` is not inert) |
| c7 `ns-default-and-import-default` | 5 | abort | 54 (wrong) | refused: `d` reads a written `export default v` |
| c1/c2 `named-ambig` | SyntaxError | 13 | 13 (wrong) | refused: conflicting `export *` bindings |
| c1/c2 `star-cycle-missing` | 4 | abort | abort | refused: resolves to no binding (missing) |
| c1 `star-as-ns` (`ns.inner.x`) | 12 | abort | abort | refused: resolves to no binding (unmodelled) |
| c1/c2 `default-plus-star` | 104 | abort | abort | refused: no Prepared home |
| c1 `ns-assign`, `ns-incr`, `ns-cmpd`, `ns-delete` | -1 | abort | abort | refused: writes a namespace member |
| c1/c2 `ns-default-call-this` | 4 | abort | abort | refused: `ns.default()` has no direct-call plan |
| c1/c2 `nonleaf-inert-default-read`, c1 `-ns` | 8 | abort | abort | refused: no Prepared home |
| c6 `iife-dropped`, `fnexpr-iife-dropped`, `call-with-arrow-arg`, `iife-read`, `throw-unresolvable-in-iife` | 8/8/8/7/throws | refused (other) | refused (other) | refused: dropped `export default` |
| c6 `arrow-read` | 7 | refused (other) | refused (other) | refused: no Prepared home |
| c7 `dflt-var-later` | 5 | 5 | refused | 5 (a `var` is inert) |
| c8 `Object.keys(ns)`, `ns["f"]()` | 6, 10 | stack overflow, abort | stack overflow, abort | refused: namespace import read as a value (#8162) |
| c7 `dflt-tdz`, `dflt-tdz-ns` | ReferenceError | abort | throws at instantiation | throws at instantiation (unchanged) |
| every other rv2 case | — | — | equal or refused | unchanged: equal to Node or refused |

All 77 rows (65 of `c1`–`c7`, 12 of `c8`): 0 abort bodies; 3 rows differ from Node: `named-let-tdz-cycle` (#8165, base too) and the two
`dflt-tdz` rows, where Node throws a ReferenceError and the binary throws during module evaluation.

Checks, round 2:

- `tests/issue-8093-prepared-import-binding-in-function-body.test.ts`: 20 tests; every refusal case asserts the stage
  `refused` (never `abort-body`) and its reason.
- test262 IR, standalone, base main `d7991061f7` vs branch, both run here (also run against `62090600b0` before the last merge, same result): `language/module-code` + `language/import`
  + `language/export` (624 rows): 201 → 201 passes, 0 pass → not-pass, 4 fail → compile_error
  (`eval-export-dflt-expr-err-get-value`, `eval-export-dflt-expr-err-eval`, `instn-named-bndng-dflt-named`,
  `instn-named-bndng-dflt-expr`: each a wrong answer before, now a planning refusal), 6 refusal texts changed; ES5
  sample (300 rows): 280 → 280, 0 changes.
- `check:prepared-bytes`: 805 rows identical to base main `d7991061f7` (748 binaries), and to `62090600b0` before the last merge.
- `check:ir-fallbacks`: OK. Nearby tests (20 files): failures identical to base (`issue-7471` three delete cases,
  `issue-7833` generators, `issue-3214` eight, `issue-4530` two).

## Review round 2 (fresh context, 2026-12-19): FAIL → findings

| # | finding | outcome |
|---|---|---|
| 1 | leaf `*default*` home and leaf namespace reads have no TDZ slot; an import cycle elsewhere runs a reader first (c4: Node -97, branch 5) | fixed: a read of a binding with no TDZ slot (a `*default*` home, a leaf's non-function binding) from a module on an import cycle refuses (`ModuleExports.onImportCycle`); the false leaf-safety comments are replaced; the named-import case is #8165 |
| 2 | `inertDefaultExpression` took every import as initialized (`dflt-alias-tdz-cycle`) | fixed: only a namespace import or an imported function declaration is inert |
| 3 | `ns.default` snapshot vs `d` live (Node 5, branch 54) | fixed by refusal: a default import of `export default <identifier>` whose binding is written refuses; #8163 keeps the routing |
| 4 | ResolveExport not the single resolution; ambiguous named import (Node SyntaxError, 13) | fixed: an ambiguous named import refuses; a `missing` one is not vetoed, since the resolution does not model TypeScript-only exports a value import may name; the fold is #8164 |
| 5 | abort bodies | fixed: each listed case refuses at planning (table above); the ambiguous-star test asserts the refusal |
| 6 | `export default c; var c = 1` refused; closure-containing default exempt from the drop refusal | fixed both: a `var` is inert (5), and every unread non-inert `export default` refuses, function and class expressions included (an `await` one stays #8161's) |
| 7 | quality | fixed: `resolveNamespaceMemberFunctionTarget` in `imported-functions.ts` shared by the call graph and the planner; one memoized `createModuleExports` per program; `symbolAt` shared; refusal policy in `prepared-import-refusals.ts`; `Set` instead of `includes`; the from-ast cast removed |
| 8 | follow-ups | 8161/8162/8163 rewritten with an Implementation Plan; #8164 and #8165 filed |

## Round 3 (third review, 2026-12-19)

Target structure: the early-read rule stays in `prepared-import-refusals.ts` and asks one predicate of
`module-export-resolution.ts`, `ModuleExports.mayRunBeforeItsImports`, which replaces `onImportCycle` (no second
graph walk). The two new refusals sit in the identifier arm beside the written-binding refusal. One `ModuleExports` per
program: `BuildIrProgramCallableBindingGraphInput` carries it (the private `CallableGraphInput` is gone).

| # | finding | outcome |
|---|---|---|
| 1 | a function of an acyclic module R reads a leaf with no TDZ slot; a module on a cycle that imports R runs first and calls it (Node -97, branch 5; 7 cases) | fixed: refuse when the reader's module is on an import cycle **or is imported, directly or not, by a module on one** (`mayRunBeforeItsImports`). Sufficiency: outside that set a module's code runs only after its imports, because any caller of its function either imports it (so, with no cycle above it, evaluates after it) or got the function from code that ran after its imports. The coarser "any cycle in the program" rule refuses the same r1/r3 cases and the acyclic diamond equally, so the finer rule costs nothing in soundness |
| 2a | `export default x` with `x` a namespace import, read through a default import: abort `"d" is not in scope` | fixed: refused, no namespace object (#8162) |
| 2b | `d = 5` / `d++` on a default import: abort | fixed: refused (an import binding is immutable, a TypeError). A named import's write still aborts as on main (`write to immutable module binding k`); it is outside this change |
| 3 | two `createModuleExports` per program | fixed: `buildIrProgramCallableBindingGraph` takes `moduleExports`; the driver passes its one instance, the ordinary pipeline and the tests build their own |
| 4 | dual export choice in the call graph | comment names #8164 next to it |

## Round 3 result (2026-12-19, branch = main `80b3ebe1a2` + this change, Node 24)

Probes (`.tmp/rv3/h.mts`, `compileMulti` with the Prepared front door; abort bodies counted; base run against main
`80b3ebe1a2` here). No case that matches Node on main fails to on the branch, except in the round-3 extra set below:

| set | base (main) | branch |
|---|---|---|
| rv2 c1–c8 (77) | 37 ABRT, 9 DIFF, 6 OK, 25 REF | 0 ABRT, 3 DIFF, 15 OK, 59 REF |
| rv3 r1 (9) | 7 ABRT, 1 DIFF, 1 REF | 0 ABRT, 1 DIFF, 2 OK, 6 REF |
| rv3 r2 (40) | 26 ABRT, 2 DIFF, 5 OK, 7 REF | 0 ABRT, 0 DIFF, 16 OK, 24 REF |
| rv3 r3 (19) | 15 ABRT, 2 DIFF, 1 OK, 1 REF | 0 ABRT, 1 DIFF, 11 OK, 7 REF |
| round-3 extra (`.tmp/rv4/q.mts`, 11) | 8 ABRT, 3 OK | 1 ABRT, 2 OK, 8 REF |

In the extra set, `import { k } from "./b.mjs"; export default k;` read through a default import answers 9 on main and
refuses on the branch (the round-2 rule: an unread `export default` of an imported non-function may throw, so it is
not inert); the one abort left is a named import's write, as on main.

The remaining DIFF rows, none a wrong answer this change introduces:

- `named-let-tdz-cycle` (rv2 c4), `offcycle-reader-named-let` (r1): a named import of a leaf `let`, Node -97, 5 on
  main and branch alike: #8165, now planned on `mayRunBeforeItsImports`.
- `dflt-tdz`, `dflt-tdz-ns` (rv2 c7): Node throws a ReferenceError at load; the branch throws at instantiation (the
  harness labels it CRASH): the same observable throw.
- `default-func-decl-live` (r3): a compile-time throw (`lacks its one exact typed body`), on main too.

Checks:

- `tests/issue-8093-prepared-import-binding-in-function-body.test.ts`: 24 tests (new: the off-cycle reader cases,
  the entry on the cycle, `typeof d`, `R.g()` through a namespace, the acyclic diamond and self-import read as Node
  does, the default-import write refusal, `export default <namespace import>`).
- Nearby: `issue-3525-multi-prepared-callable-bindings`, `issue-3518-native-family-source-identity`,
  `issue-8151-declaration-arguments-object`, `prepared-module-declaration-values`, `issue-7685`, `issue-3525` module
  init, `issue-7500`, `issue-7829`, `prepared-module-literal-storage`: pass. `issue-7833` (generators) and `issue-8050`
  (stack overflow) fail identically on main `80b3ebe1a2`.
- test262 IR standalone, base main `80b3ebe1a2` vs branch, both run here: module-code + import + export (624 rows)
  201 → 201, 0 pass → not-pass; ES5 sample (300 rows) 281 → 281, 0 changes.
- `check:prepared-bytes`: 805 rows identical to main `80b3ebe1a2`. `check:ir-fallbacks`: OK. Ratchet chain: OK.

## Merge-queue fixes (2026-12-19, base main `f9ceb4379d`)

The merge group failed `quality` on two gates this change caused:

- **compiler-boundaries** (`unclassified-module`): the two new files had no row in
  `scripts/compiler-boundaries.json`. Both are now `mixed-needs-split` with destination `frontend-ts`, next to
  `src/ir/module-init-vars.ts`: they read only the TypeScript AST.
- **import-cycles** (`twoWayDirEdges[codegen->ir]` 303 → 304): the new value edge was
  `codegen/multi-prepared-callable-orchestration.ts -> ir/module-export-resolution.ts`. The fix removes it with no
  grant: `BuildIrProgramCallableBindingGraphInput.moduleExports` is now optional. `program-source.ts` passes the
  instance its lowering shares, and the codegen caller leaves it out, so the graph resolves the same `sourceFiles`
  itself.

The `issue-tests-pinned` failures in the same run were already there:
`tests/issue-1712-capture-closure-dispatch.test.ts` (3) and `tests/issue-3520-closure-host-bridge-abi.test.ts` (2)
fail the same way on plain main `f9ceb4379d`, run locally, and in the merge group of #8260 (job 155674778176), which
then landed.
