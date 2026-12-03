---
id: 7685
title: "Prepared path: ES-module top-level var and function bindings get the script-var home; export ABI for dynamic values"
status: in-progress
created: 2026-12-02
updated: 2026-12-02
priority: high
feasibility: medium
reasoning_effort: high
horizon: m
sprint: current
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
related: [7684, 7354, 7715, 2949, 7105]
---

# ES-module top-level bindings on Prepared standalone

Milestone M2 of the acorn umbrella #7684 (the lead's issue): acorn in its real module form (`dist/acorn.mjs`, unmodified) on the Prepared
whole-program path, standalone.

## Problem (measured)

All runs: `origin/main` d93a7ae7, 2026-12-02, `compile(..., { target: "standalone",
allowJs: true, wholeProgram: { kind: "prepared-program-required", version: 1 } })`
through `src/test262/test262-prepared-entry.ts`.

- `acorn.mjs` stops at its first statement:
  `module binding astralIdentifierCodes has no exact typed storage: not-direct`.
- Shape of the file (TypeScript parse of `dist/acorn.mjs` 8.16.0): 422 top-level
  statements, 100 top-level `var` declarators, 3 `var` declarators nested in a
  top-level `for` (`i`, `list`, `ecmaVersion`), 41 function declarations, no
  `let`/`const`/`class` at top level, one `export { … }` list of 22 names.
- Lead census (instrumented run, `origin/main` e773924b8e, 2026-12-02): 75
  module-scope vars are "not direct"; they cascade into 298 of 321 failing
  module-init statements.
- Minimal module repros, base → with the exclusions lifted by hand (a throwaway
  local edit, not this PR's code):

  | module source | base | exclusions lifted |
  | --- | --- | --- |
  | `var o = { x: 1 }; var y = o.x;` | not-direct | compiles |
  | `var u; function set() { u = 5; } set();` | not-direct | compiles |
  | `var a = { x: 1 }; a.x = 2;` (JS property declaration) | not-direct | compiles |
  | `var x; var x = 2;` (repeated `var`) | not-direct | compiles |
  | `function g() {…} var h = g; h();` (declaration read as a value) | not-direct | compiles |
  | `var o = {…}; export function f() { return o.x; }` | not-direct | **invariant crash** (`return[0] type externref not assignable to declared result f64`) |
  | `var version = "8.1"; export { version };` | not-direct | refused at the export join (`global-export-join`) |
  | `function parse(i, o) {…} export { parse };` | `export-binding-join` | same |

  With the three exclusions lifted, `acorn.mjs` moves to the next wall, the
  RegExp literal (`regexp-constructor-unsupported`, sibling lane #7689).

Cause. A script `var` on this path lives in a home the IR allocates
(`irOwnedScriptVarHome`, `src/ir/module-binding-script-var-home.ts`). Three
places refuse the same home to an ES-module `var` for a reason that belongs to
the ordinary pipeline only (legacy's `__mod_*` slot of a module `var` is shared
under the #2949 scalar rule):

1. `irOwnedScriptVarHome` returns no home for a declaration in an external module;
2. `scriptVarHomeOf` and `directTopLevelDeclaration` (`src/ir/module-bindings.ts`)
   key the home, the repeated-`var` rule and the JS-property-declaration rule on
   "the file is a script";
3. `functionDeclarationsReadAsValues` (`src/ir/function-declaration-values.ts`)
   returns nothing for a module, and `isModuleInitGlobalDeclaration`
   (`src/ir/module-init-vars.ts`) models nested `var` lists in scripts only.

Open PR [#7715](https://github.com/loopdive/js2/pull/7715) adds a second,
narrower mechanism for the same binding class (`preparedModuleLiteralVars`:
private `var`s with an array or string literal initializer, modules without
dependencies). This issue gives every module `var` the one existing home
instead; if #7715 lands first, its set is folded into the home here.

## Implementation Plan

Two PRs. (a) is this PR. (b) is planned below and reported to the lead before
any code, because it fixes a public ABI.

### (a) Module top-level `var` and function bindings share the script-var home

Semantics. A module's top-level `var` and function declarations are bindings of
the module environment record (§16.2.1.6.4 InitializeEnvironment): hoisted,
`undefined` before the initializer runs, no property on the global object.
`let`/`const`/`class` keep their existing storage and refusals (acorn has none
at top level); nothing here changes them.

Target structure: no new module, no new option. The rule "which `var` has an
IR-owned home" stays in the one classifier; the resolver stops second-guessing
it by source kind.

1. `src/ir/module-binding-script-var-home.ts`, `irOwnedScriptVarHome`: drop the
   external-module exclusion. Every other condition already holds for a module:
   the sole-startup-source rule (a program of one source: an importing or
   imported module could otherwise run code before this module's init stores the
   hoisted `undefined`), the reads proof for the typed home, the function-name
   clash refusal. Update the file's header comment: the home is the home of a
   top-level `var` of the program's only startup source, script or module.
2. `src/ir/module-bindings.ts`:
   - `scriptVarHomeOf` drops its `isExternalModule` test; the classifier option
     is the single authority.
   - `directTopLevelDeclaration`: the three uses of `script` (repeated `var`
     admitted, "no home, no binding", JS property declarations are not a second
     binding) become "the `var` has a home", so a module `var` with a home
     follows exactly the script rule and a module `var` without one keeps the
     #2949 scalar rule unchanged.
   - The ordinary pipeline must not change: codegen's classifier
     (`scriptVarHome` / `scriptVarHomeSlot`, `src/codegen/index.ts`) answers
     `undefined` for an ES-module `var`, with the reason next to it (legacy's
     module slot is shared under #2949's rule, not as a home). That moves the
     exclusion to the classifier that owns the reason; it is not a new branch
     in the resolver.
3. `src/ir/function-declaration-values.ts`, `functionDeclarationsReadAsValues`:
   drop the external-module exclusion. An export specifier (`export { parse }`)
   is not a value read (it names the unit; the export join's question), so
   `readsValue` excludes it by the identifier's parent, next to the two existing
   exclusions.
4. `src/ir/module-init-vars.ts`, `isModuleInitGlobalDeclaration`: a nested `var`
   list of a module declares the same module-environment binding as a script's
   declares a global. Lift the script-only test only if the ordinary pipeline's
   answer stays the same (it is shared); otherwise pass the distinction through
   the existing `ScriptVarModel`. Measure first with
   `for (var i = 0, list = [1, 2]; i < list.length; i++) { var v = list[i]; }`.
5. Typed lane (`export function f() {…}`, a declaration with the `export`
   modifier keeps the checker's numeric contract, `dynamicLane`,
   `src/ir/source-dynamic-contracts.ts`): a body that returns the dynamic value
   must be refused by name at build, never reach the program invariant. Find the
   rule that already converts or refuses for an annotated result
   (`export function f(): number { return o.x }` compiles today) and make the
   unannotated case take the same path or a named `IrUnsupportedError`; do not
   add a second check.
6. No global-object property: verify (test) that a module `var` and a module
   function declaration create no property (`globalThis.x === undefined`,
   `"x" in globalThis === false`) and that module top-level `this` stays
   `undefined`. If a script-only path would register one, gate it on the source
   kind where the registration lives.
7. Comments that say "script `var`" where the rule now covers both
   (`source-dynamic-provenance.ts` `bindingCarries`, the resolver option doc)
   are corrected; no renames of exported identifiers in this PR (rename is
   churn across the M1 lanes #7686–#7691; file it if wanted).

Reuses: `irOwnedScriptVarHome`, `IrScriptVarHome`, the dynamic provenance, the
function-value homes, the module-init prologue that stores the hoisted
`undefined`. Removes: three source-kind special cases; and, once #7715 is on
main, its `preparedModuleLiteralVars` option, `preparedModuleLiteralBinding` and
the provenance walk behind them (their cases become plain homes; their tests
stay and must pass).

Not in (a): script-form behaviour (lanes #7686–#7691); lexical module bindings;
the export join.

Code-quality acceptance criterion: the diff adds no resolver option, no new
`src/` file and no branch on "is ES module" in `src/ir/` that is not the
semantic difference itself (global-object property, `this`); the net change in
`src/ir/module-bindings.ts` is ≤ 0 lines; every lifted exclusion is deleted, not
bypassed by a parallel arm.

Tests: `tests/issue-7685-prepared-module-var-home.test.ts`, through
`tests/helpers/prepared-node-agreement.ts`: the rows of the table above that
compile (value agreement with Node), hoisting (`undefined` read before the
initializer through a hoisted function), repeated `var`, a function declaration
read as a value and its identity, a nested `for`-head `var`, no global-object
property, the named refusal of the typed-lane dynamic return, and that
`export { v }` of a homed `var` is refused at the export join (until (b)).

Verification:
- `npm run -s check:prepared-bytes` identical to base; `scripts/byte-diff-corpus.mts`
  `--corpus sample` and `--corpus prepared` identical against a base checkout
  (ordinary and gc bytes must not move). A difference in the prepared corpus is
  expected only for a module file that was refused before; list each.
- test262 on the Prepared path (`TEST262_COMPILER_PATH=ir`), module-flagged
  tests only (`language/module-code`, `language/export`, `language/import`
  via `TEST262_PATH_FILTER`): no pass → not-pass against the same run on base.
- Existing suites: `tests/issue-2856-module-bindings.test.ts`,
  `issue-3520`, `issue-3523`, `issue-3525`, `issue-5289`, `issue-7470`, and the
  script-var suites that `git grep -l "irOwnedScriptVarHome\|scriptVarHome" tests`
  names.
- `acorn.mjs` first refusal before and after, recorded in the PR.

### (b) Export ABI for dynamic values (plan only; needs a decision)

Today the Prepared export join (`src/compiler/ir-program-presentation.ts`)
accepts an exported function only with a numeric or Boolean signature and an
exported variable only when numeric. acorn exports functions with dynamic
parameters and results (`parse`, `parseExpressionAt`, `tokenizer`,
`isIdentifierChar`, …), constructors (`Parser`, `Node`, `Token`, …), objects
(`tokTypes`, `tokContexts`, `keywordTypes`, `defaultOptions`), regexps and a
string (`version`).

What the ordinary standalone compiler emits for the same module (measured,
d93a7ae7): `export { parse }` is a Wasm function export; exported non-function
bindings (`version`, `tokTypes`, `Parser`, a numeric `n`) are **not exported at
all**. So there is no existing convention for dynamic variables to mirror.

Options for a dynamic exported binding:

| | what the host sees | live binding | cost |
| --- | --- | --- | --- |
| 1. carrier global | `(export "version" (global (mut externref)))` | yes (the home itself) | exposes a mutable internal global; the host can write it |
| 2. getter function | `(export "version" (func (result externref)))` | yes (reads the home) | one tiny function per export; name is a call, not a value |
| 3. function exports only | functions with carrier params/result; variables refused or omitted as today's ordinary lane | n/a | acorn's `Parser`, `tokTypes`, `version` stay unreachable |

Recommendation (to confirm with the lead): exported **functions** export their
unit with the dynamic carrier in every dynamic slot (`externref`, the lane's
carrier), which is what the ordinary standalone lane already does; exported
**variables** export an immutable view as a getter function (option 2), because
an ES export is read-only for the importer and option 1 would hand the host a
writable internal. A function declaration exported by name is the direct
function; a `var` holding a function (`var Parser = function …`) is a variable
export (the getter returns the function value). The join's witness grows from
"numeric" to "numeric, Boolean or the dynamic carrier"; no second join.

Open questions for the lead: whether a standalone host must be able to call an
exported function value it got from a getter (that needs the exported
`__js2_call_fn_argc_N` trampolines, which the ordinary lane exports), and
whether `--wit` output must cover dynamic exports in the same PR (proposal: no,
keep the existing `unmapped-wit-export` refusal).

## Acceptance

- (a): the compiling rows above compile and agree with Node on the Prepared
  standalone path; `acorn.mjs` no longer reports any `module binding … not-direct`
  as its first refusal; no invariant crash for the typed-lane case; bytes and
  module-flagged test262 verdicts as stated under Verification; the code-quality
  criterion holds; adversarial review verdict recorded in the PR.
- (b): decided and built in its own PR.

## Result

### (a), PR 1

Measured on the branch merged with `origin/main` 4a72c98d, 2026-12-03 (base = that commit in a second checkout).

What changed:

- `src/ir/module-binding-script-var-home.ts`: the classifier homes a module `var` (exclusion deleted).
- `src/ir/module-bindings.ts` (net -2 lines): `scriptVarHomeOf` asks only the classifier; the repeated-`var` and
  JS-property rules key on "has a home"; without a home only a module's own top-level statement `var` keeps the #2949
  scalar rule (a nested one is refused by name).
- `src/codegen/index.ts`: the ordinary pipeline's classifier answers `undefined` for a module `var`, so its output
  does not change.
- `src/ir/function-declaration-values.ts`: module declarations read as values get their home; an export specifier is
  not a value read.
- `src/ir/module-init-vars.ts`: `isModuleInitGlobalDeclaration` no longer tests the source kind.
- `src/ir/module-binding-script-var.ts`: the typed home's reads proof follows a spelling inside an `export`ed hoisted
  function that is itself not callable before the initializer. Needed so that the typed program
  `export function main(): number { return f(); } function f() { return x; } var x = 1;` keeps its typed `x` (it ran
  on base through the #2949 rule; with a dynamic home `main` trapped). The general rule for every hoisted function
  would retype script `var`s and is left out on purpose.
- `src/ir/source-dynamic-contracts.ts`: an unannotated function declaration's returned dynamic value is checked
  against its inferred result through main's #7714 `carrierReturns` mechanism (refusal by name instead of the
  invariant crash).
- `src/ir/this-binding.ts`: a module's top-level `this` is not the global object (refused by name today).

Numbers:

- `acorn.mjs` first refusal: `module binding astralIdentifierCodes ... not-direct` (base) → `RegExp literal has no
  provider` (head; sibling lane #7689).
- `npm run -s check:prepared-bytes`: 804 of 804 programs identical to base.
- Ordinary pipeline, 15 module sources (nested and repeated vars, patterns, function values, acorn.mjs) × `.ts`/`.mjs`
  × gc, standalone, wasi: 90 of 90 outcomes identical to base.
- test262, module-flagged files on the Prepared path (`scripts/ir-census/prepared-census.mts --harness real`, 832
  files): pass 6 → 28, no pass → not-pass; 10 files go from compile error to a run-time abort (`unreachable`).
- BYTE_DIFF_CORPORA
- Existing suites (issue-2856, 3520, 3523, 5289, 7470, 7106 script-var homes; 79 files): the same 83 tests fail on
  base and on head (measured before the merge of main, on 7a3af37d); no expectation was changed.

Not observable, so not tested: "no global-object property". Module code is strict and `globalThis` is not in scope
on this path, so a module cannot reach the global object; the refusal of top-level `this` is tested instead.

Known limits carried over from base, not introduced here: a module whose vars are all numeric and that has no home
(a program of several sources) still reads the #2949 slot's zero before the initializer.

Fold of #7715: still open when this PR was written; whichever lands second removes `preparedModuleLiteralVars`.

Adversarial review (fresh context, diff + plan only), round 1: "quality goal NOT met", two correctness bugs. Fixed:
the multi-source nested-`var` miscompile (now a named refusal, tested), the `exportsTypedFunction` heuristic (deleted;
replaced by the reads-proof step above), the model-as-pipeline proxy in `isModuleInitGlobalDeclaration` (deleted),
the duplicate of #7714's return check (reduced to supplying the inferred type), stale comments, test gaps.
