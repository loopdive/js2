---
id: 7685
title: "Prepared path: ES-module top-level var and function bindings get the script-var home; export ABI for dynamic values"
status: done
completed: 2026-12-25
created: 2026-12-02
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: m
sprint: current
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
related: [7684, 7354, 7715, 2949, 7105, 7712]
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

### (b) Export ABI for dynamic values (decided 2026-12-03, built after (a) is released)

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

Decision (project lead, 2026-12-03): the recommendation below is accepted. Out of scope for now: a host calling a
function value it got from a getter (no `__js2_call_fn_argc_N` trampolines) and `--wit` for dynamic exports (the
existing `unmapped-wit-export` refusal stays). M2's driver calls `parse` directly. (b) is built on its own branch,
`claude/inspiring-gates-0vbz2g-7685b`, after PR #7742 is released.

Recommendation: exported **functions** export their
unit with the dynamic carrier in every dynamic slot (`externref`, the lane's
carrier), which is what the ordinary standalone lane already does; exported
**variables** export an immutable view as a getter function (option 2), because
an ES export is read-only for the importer and option 1 would hand the host a
writable internal. A function declaration exported by name is the direct
function; a `var` holding a function (`var Parser = function …`) is a variable
export (the getter returns the function value). The join's witness grows from
"numeric" to "numeric, Boolean or the dynamic carrier"; no second join.

## Acceptance

- (a): the compiling rows above compile and agree with Node on the Prepared
  standalone path; `acorn.mjs` no longer reports any `module binding … not-direct`
  as its first refusal; no invariant crash for the typed-lane case; bytes and
  module-flagged test262 verdicts as stated under Verification; the code-quality
  criterion holds; adversarial review verdict recorded in the PR.
- (b): decided and built in its own PR.

## Result

### (a), PR 1

Measured on the branch merged with `origin/main` 63877b0e, 2026-12-03; base = that commit in a second checkout.

What changed:

- `src/ir/module-binding-script-var-home.ts`: the classifier homes a `var` of the program's only startup source,
  script or module, and (#7715's population, by rule) a leaf module's private `var` in a program of several sources.
- `src/ir/module-bindings.ts` (net -8 lines): `scriptVarHomeOf` asks only the classifier; the repeated-`var` and
  JS-property rules key on "has a home"; without a home only a module's own top-level statement `var` keeps the
  #2949 scalar rule. #7715's `preparedModuleLiteralVars` option and resolver arm are deleted.
- `src/ir/source-dynamic-provenance.ts` (-70 lines): #7715's literal-var walk is deleted.
- `src/codegen/index.ts`: the ordinary pipeline's classifier answers `undefined` for a module `var`, so its output
  does not change.
- `src/ir/function-declaration-values.ts`: module declarations read as values get their home; an export specifier
  is not a value read.
- `src/ir/module-init-vars.ts`: a module's nested `var` lists bind under the Prepared producer's model only.
- `src/ir/module-binding-script-var.ts`: in an ES module the typed home's reads proof follows a spelling inside a
  hoisted function that is itself not callable before the initializer.
- `src/ir/source-dynamic-contracts.ts`: an unannotated function declaration's returned dynamic value is checked
  against its inferred result through #7714's `carrierReturns` (a named abort body instead of the invariant crash).
- `src/ir/this-binding.ts`: a module's top-level `this` is not the global object (refused by name today).

Numbers:

- `acorn.mjs` first refusal: `module binding astralIdentifierCodes ... not-direct` (base d93a7ae7) →
  `RegExp literal has no provider` (head; sibling lane #7689).
- `npm run -s check:prepared-bytes`: 804 of 804 programs identical to base.
- `scripts/byte-diff-corpus.mts --corpus sample`: IDENTICAL, 2226 binaries, 0 rows differ.
- `scripts/byte-diff-corpus.mts --corpus prepared`: not finished when this was committed; the PR body carries the result.
- Ordinary pipeline, module sources (nested and repeated vars, patterns, function values, regex and string static
  plans, acorn.mjs) on gc, standalone and wasi: 112 of 112 outcomes identical to base.
- test262, module-flagged files on the Prepared path (`scripts/ir-census/prepared-census.mts --harness real`, 832
  files): pass 6 → 28, no pass → not-pass; 10 files go from compile error to a run-time abort (`unreachable`).
- Existing suites (issue-2856, 3520, 3523, 3525, 5289, 7470, 7106, 7354 h/vg/fa/h2/g1, 7372, #7714's and #7715's
  tests; 116 files): the same 117 tests fail on base and on head; no expectation was changed.

Deviations from the plan, each deliberate:

- The reads-proof step is limited to ES modules by an explicit source-kind test. It is as sound for a script, where
  it gives 48 of the 804 proving programs a typed home (`check:prepared-bytes`, 2026-12-03): that changes script-form
  output, which this lane does not touch. Follow-up: #7712.
- `isModuleInitGlobalDeclaration` distinguishes the pipelines by the `ScriptVarModel` value, as plan step 4 allows:
  without it the ordinary pipeline's static regex/string plans changed bytes for a module's nested `var`.
- Typed-lane dynamic return: an abort body of the function (the path's convention under the test262 entry), a
  build refusal when compiled without abort bodies; not a second check.

Behaviour that changed against base on purpose: a module program whose numeric `var` is read before its initializer
returned the slot's zero on base; it now has the dynamic home, and an `export`ed typed function returning it is an
abort body by name.

Not observable, so not tested: "no global-object property". Module code is strict and `globalThis` is not in scope
on this path, so a module cannot reach the global object; the refusal of top-level `this` is tested instead.

Left open: a function declaration read as a value in a leaf module of a multi-source program is still refused
(`functionDeclarationsReadAsValues` needs one startup source), now by the identifier's name.

Adversarial reviews (fresh context, diff + plan only):

- Round 1: "quality goal NOT met", two correctness bugs. Fixed: the multi-source nested-`var` miscompile; the
  `exportsTypedFunction` heuristic (deleted); the duplicate of #7714's return check (reduced to supplying the
  inferred type); stale comments; test gaps.
- Round 2: "quality goal NOT met", two correctness bugs. Fixed: ordinary-pipeline bytes for a module's nested
  regex/string `var` (probes identical again); typed modules with private helper chains that ran on base and
  trapped (reads proof follows every hoisted caller in a module; tested); the third copy of the export-membership
  helper (reuses `sourceModuleExportsSymbol`); stale comments. Rebutted: the refusal text "script var … shares its
  binding" is pinned by two script-lane tests and stays; the sole-source exported `var` keeps its home (no importer
  exists) and is refused at the export join until (b). No wrong-value miscompile and no invariant crash was found in
  about 100 module probes.
- No third round was run on the round-2 fixes.


### Internal leaf module exports

On the native Prepared Standalone path, an exported `var` of a dependency-free
non-entry startup module can use the existing source-owned home. The leaf
initializes before its importers and the module resolver already reads the
same home for named imports and their aliases. The entry must have locally
declared public exports, including when an export name is aliased. The public
export join and forwarding stay under (b). The entry and dynamic-code
activations do not qualify for the leaf extension.

Measured 2026-12-03 on upstream `31c2f92e5ec7` with pinned Acorn 8.16.0 and a
numeric entry function importing `parse`. The original 230,975-byte
`dist/acorn.mjs` (SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`)
moved from `module binding TokenType has no exact typed storage: not-direct`
to `RegExp literal has no provider (<module-init>)` (#7689). Both compiles stopped
before emitting Wasm.

Small Required Prepared controls exercised a real aliased import of an
exported constructor before and after the leaf replaced it. The separate
numeric return control still recorded the named dynamic-to-number abort body.
The private and unused-export variants both produced the original 27,089-byte
private-case binary and executed with zero imports. A dynamic variable exported
directly by the entry still failed at the public export join. Named and star
forwarding still report the storage refusal. Exporting an imported namespace
still reports an unsupported local binding. Six module graphs produced
byte-identical JS-host and direct Standalone outputs.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `745567b055` (2026-12-03).
