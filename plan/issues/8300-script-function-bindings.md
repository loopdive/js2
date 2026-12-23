---
id: 8300
title: "Prepared path: one binding per Script function name (ES5 §10.5 declaration merging)"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8232, 7354, 7106]
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/claude-es5"
---

# Prepared path: one binding per Script function name

GlobalDeclarationInstantiation (ES5 §10.5 steps 5 and 8; ES2015+ §16.1.7 steps 8–10
and 16) gives a Script one binding per top-level function name. The binding holds
the function object of the **last** declaration of the name before any code runs.
An earlier declaration of the name never becomes a function object. A `var` of the
same name creates no binding: its initializer, if any, is a store into the
function's binding when its statement runs.

The Prepared whole-program path refused every such program. The TypeScript checker
models neither rule: it merges duplicate declarations into one symbol whose
`valueDeclaration` is the **first** one (calls are typed by the first signature),
and it gives each `var` declarator of the name a symbol of its own.

## Measured baseline

Cluster C-decl-merge of the ES5 residue: 9 files, all `compile_error` on main
`702ed062d0` (2026-12-21, scoped run of `tests/test262-chunk-dynamic.test.ts`,
`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`; result file
`benchmarks/results/dm-base-results-dm-base.jsonl`, local):

| Files | Refusal |
| --- | --- |
| `built-ins/Function/15.3.5.4_2-39gs`, `-40gs`, `-41gs` | `source declaration and prepared callable slots disagree` |
| `language/reserved-words/unreserved-words`, `statements/function/S13_A19_T1` | `script var X shares its binding with a function declaration` |
| `statements/function/S13_A6_T1` | `function declaration '__func' read as a value has a second declaration` |
| `statements/function/S13_A6_T2`, `S14_A5_T1`, `S14_A5_T2` | `direct call to "__func" has no exact AST-site plan in <module-init>` |

The three `15.3.5.4_2-*gs` files have a different cause: `function f1() { function
f() {…} return f(); }`. The checker types `f1` as returning `void`, but
its body returns a closure's call result, so the Prepared contract gives `f1` one
dynamic result. The presentation's source-declaration join compared result counts
(0 against 1) and refused.

## Implementation Plan

**Module.** A new module `src/ir/modules/script-function-bindings.ts` owns the
Script's top-level function bindings, computed once per source file:

- `liveFunctionDeclaration(declaration)`: the last declaration of the name;
- `isRedeclaredScriptFunction(declaration)`: the name has more than one body;
- `sharesFunctionBinding(node)`: a top-level identifier `var` of the name, which
  has no storage of its own;
- `functionVarStores(declaration)`: the initialized `var`s that store into the
  function's binding.

**Duplicate removed.** `isBareFunctionVar` (`module-init-vars.ts`, #8232) is moved
into this module and generalized to initialized `var`s (`sharesFunctionBinding`).
Its four consumers (`module-init-plan.ts`, `program-source-globals.ts`,
`module-binding-script-var-home.ts`, `from-ast.ts`) ask the new predicate. No
consumer re-derives "last declaration of the name" or "a var shares the binding".

**What it reuses.** No new lowering mechanism and no new resolver hook:

- A redeclared name, or one an initialized `var` writes, gets the existing value
  home of function declarations read as values (#7354 Fa). Its calls go through
  that home (the binding call that #7354 H2 uses for rewritten bindings), so no
  direct call is planned for a name with several bodies.
- `preparedBindingRewritten` counts a `var` store as a write, so the home is
  mutable and the existing guards (direct calls, provenance) treat it as
  rewritten. Next to it, `module-binding-script-var.ts` owns the two composed
  facts every consumer asks: `declarationsStoreInto(name)` (an Annex B block
  function or an initialized `var` stores into the binding) and
  `callReadsBinding(checker, declaration)` (a call of the name reads its binding:
  the binding is rewritten or the name is redeclared). The direct-call planner,
  the source-dynamic provenance and `declarationsReadAsValues` all ask
  `callReadsBinding`.
- A shared `var`'s initializer takes the existing store-only arm of
  `lowerVariableDeclaration` (`from-ast.ts`), the arm a hoisted function-local
  `var` already uses.
- The source-dynamic provenance reads a call of a redeclared name as dynamic (the
  checker types it by the first declaration).
- `collectReassignedTopLevelFunctions` keeps one live seed per name (its live
  declaration). Before, a redeclared name written by an assignment produced two
  seeds and the `duplicate-live-seed` invariant threw, on both pipelines.
- The presentation join (`checkAbiExports`, `ir-program-presentation.ts`) lets a
  `void` source result be carried by one dynamic result, next to the existing
  rule that lets any primitive slot be carried by the dynamic value.

The shared resolvers that the ordinary pipeline also uses
(`makeIrIdentityImportedFunctionResolver`, `makeCallableForSymbol`) are not
changed. The new predicates answer only for a Script (not an ES module, where a
duplicate is an early error), and every Prepared-only consumer is behind the
`"with-for-in-of-heads"` model or the Prepared dynamic lane.

**Code-quality acceptance criteria.**

- One module answers every question about a Script function binding. The old
  `isBareFunctionVar` is deleted, not kept next to the new predicate.
- `from-ast.ts` grows only by the import and one condition on the existing
  store-only arm (no second copy of the arm).
- `prepareIrProgramSources` does not grow: the value-home registration moves into
  `prepareDeclarationValueGlobals` next to `prepareSourceGlobals`.
- No function crosses 300 lines; no new resolver hook or option.

**Correctness acceptance criteria.**

- The 9 cluster files pass on the Prepared path.
- No pass → not-pass among the whole directories the files live in:
  `test/built-ins/Function/`, `test/language/statements/function/`,
  `test/language/reserved-words/`.
- The pinned refusals that this change lifts are moved to agreement tests. The
  `var` shapes that still have no sound home (a loop head, a nested `var`, a
  pattern) keep their refusal.

## Size budget

`loc-budget-allow: src/ir/from-ast.ts` (2026-12-21): `from-ast.ts` is at its LOC
ceiling. The change adds the import of the new module and folds one condition
into the existing store-only arm of `lowerVariableDeclaration` (+4 lines). The
branch has to be in the statement lowering, and the arm is shared rather than
copied.

## Results

Measured on 2026-12-21 with scoped local runs of `tests/test262-chunk-dynamic.test.ts`
(`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, `COMPILER_POOL_SIZE=2`,
`TEST262_ORACLE_MODE` unset). The result files are local, under `benchmarks/results/`.

| Set | Base `702ed062d0` | Branch head `ad572b8217` |
| --- | --- | --- |
| The 9 cluster files | 0 pass, 9 compile_error | 9 pass |
| Neighbours: the 462 files directly in `built-ins/Function/`, `language/statements/function/` and `language/reserved-words/` | 358 pass, 38 fail, 60 compile_error, 6 compile_timeout | 367 pass, 37 fail, 51 compile_error, 7 compile_timeout |

After the review fixes and a merge of main, both sides were re-measured with freshly
built compiler and runtime bundles:

| Set | Base `1aec7901c6` (main) | Branch head `1fcb7c93d8` |
| --- | --- | --- |
| The 9 cluster files | 0 pass, 9 compile_error | 9 pass |
| The same 462 neighbours | 364 pass, 37 fail, 60 compile_error, 1 compile_timeout | 373 pass, 37 fail, 51 compile_error, 1 compile_timeout |

The only transitions are the 9 cluster files (compile_error → pass).

- **Transitions.** The 9 cluster files went from compile_error to pass. No file went
  from pass to another status. One more file changed: `built-ins/Function/prop-desc.js`
  timed out under load (fail → compile_timeout). Run alone on the branch it fails with
  the same error as on base. The same 6 other files time out in both runs, so they
  are not measured.
- **Ordinary pipeline.** A byte-diff of the sample corpus
  (`scripts/byte-diff-corpus.mts --corpus sample`, `STRIDE=100`, 588 compiles in the
  `default` and `wasi` modes) between base and branch head is IDENTICAL: 483 identical
  binaries, 105 compiles that fail on both, 0 rows differ. The JS-host `gc` target left
  main with #8057, so there is no gc output to compare.
- **One shape changes on every target.** The live-seed fix is in shared code
  (`collectReassignedTopLevelFunctions`, `module-init-plan.ts`), so the ordinary
  pipeline changes too, on the `default` (JS environment), `wasi` and `standalone`
  targets: a function declared twice whose name an assignment writes went from a
  compile failure (`live seed f occurs more than once`, or the checker's `Cannot
  assign to 'f' because it is a function.`) to compiled output. The review compiled
  62 programs on the three targets at base `d8e33a88e7` and head `8ee31bcd55`: only
  this shape (probes p12 and q22) differs, and every binary that compiled on base is
  byte-identical. On the `default` target the newly compiled programs agree with
  node, except one variant whose single-declaration form already disagreed on base.
- **Tests.** The new `tests/issue-8300-script-function-bindings.test.ts` and the other
  three changed root test files pass (pre-push hook at `ad572b8217`). So do the related
  files `issue-7456`, `issue-3523`, `issue-3518`, `issue-7953`, `es5-a19`,
  `issue-7354-l0c`, `issue-7354-h` and `issue-7354-x`. `issue-4182-annexb-global-blockfn`
  (9 tests) and `issue-7372-nested-script-var` (2 tests) fail the same way on base and
  branch.
- **Three stale expectations re-pinned.** Three expectations in the Fa and H2 test
  files failed on main before this change (found by `git bisect --first-parent`, one
  test at a time, between `288fa0b65c` where they passed and `365267bb51`). They now pin
  the current behaviour, checked against node, because the pre-push hook runs those
  files in full:
  - the sloppy function's `this` through the home: changed by #7737 (PR 7981,
    `a364d3aed6`), which binds `this` for a named call through the home;
  - the destructuring write of the name: changed by #8113 (PR 8217, `cefee057fe`),
    which lowers destructuring assignment on the Prepared path;
  - the var in a source where the global object escapes: changed by #8143 (PR 8247),
    which makes such a var a property of the global object.
- **Rest-parameter expectations re-pinned (2026-12-22).** PR 8426 (#8383) landed rest
  parameters on main after this branch was reviewed. Three tests of
  `tests/issue-7354-fa-function-values.test.ts` pinned them as refused and fail on main
  alone (`151b6e556a`) as well. A function expression with a rest parameter now agrees
  with node, has the all-dynamic signature with `length` ending at the rest parameter,
  and is a static closure value. The refusal pins stay, on an async function, which still
  has no all-dynamic contract. No source change. The 462 neighbour files re-run on the
  merge `f5f5791a83`: 388 pass, 35 fail, 38 compile_error, 1 compile_timeout (373 pass on
  `1fcb7c93d8`; the gain comes from main). The one file that left pass,
  `reserved-words/ident-name-keyword-accessor.js`, timed out under load. It and the 9
  cluster files pass on the next merge of main.
- **Not covered.** A `var` of a function's name in a loop head, a nested block or a
  pattern still refuses. A read of the binding through the global object (`this.f`)
  aborts at run time (`js.value.unsupported`), like other global-object reads on this
  path. A declaration that a later one of the same name supersedes is still a terminal
  unit: its body is compiled although nothing calls it, and its refusal still refuses
  the program. `function* g(){ yield 1; } function g(){ return 2; }` refuses with
  `generator g: its generator objects need its function object's prototype`. Leaving
  superseded declarations out of the Prepared unit inventory touches the inventory,
  its codec and the identity maps every planner reads, so it is a follow-up.
