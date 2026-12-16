---
id: 7953
title: "Prepared IR path: binding patterns in every declaration position, array rest (ES2015 §8.6.2, §14.3.3)"
status: done
assignee: ttraenkler/claude-es2015-patterns
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7928]
related: [7839, 7844, 7831]
# 2026-12-12: src/ir/from-ast.ts +13: the wiring of two positions into the one pattern walker (a module-global
# binder for a top-level pattern, the pattern head of the dynamic for-of). The walker itself is
# src/ir/dynamic-binding-pattern.ts. src/ir/module-bindings.ts +2: one rule in `scriptVarHomeOf` (a lexical pattern
# leaf asks the lexical home classifier), which belongs to the resolver that already asks it.
# 2026-12-12 (review fixes): src/ir/from-ast.ts +1 more (two import lines for the shared `emitDefineDataProperty`
# and `REALM_TYPE_ERROR`, minus the call they replace).
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/module-bindings.ts
---

# #7953 — Binding patterns in every declaration position on the Prepared path

## Problem

#7928 lowered binding patterns over dynamic values, but only inside functions and only where the pattern is a
`var`/`let`/`const` declaration or a parameter. The remaining refusals, measured 2026-12-09 on main a9df2da8d (local IR
standalone run of 400 random files of the 4,271 ES2015 `dstr` files; 92 pass):

| Refusal | Files of 400 |
| --- | --- |
| "whole-program binding pattern requires the existing destructuring producer" (a top-level `var`/`let`/`const` pattern) | 20 |
| for-of head pattern over a dynamic value ("array-pattern head needs an indexable vec", "destructuring init not in slice 6", for-of as a function's last statement) | 14 |
| "destructuring catch param not in slice 9" | 6 |
| "rest element in a dynamic binding pattern" | 6 |
| `__new_TypeError has no Prepared intrinsic` (a pattern over a `null`/`undefined` literal) | 5 |
| a `let`/`const` declaration as a function's last statement | 4 |

Assignment patterns (`[a] = v`, 24 files with the for-of heads that are assignment targets) are a separate
mechanism and not part of this issue (id #7955 is reserved for it; no issue file exists yet).

## Implementation Plan

Target structure: every position reuses the one walker for dynamic sources (`lowerDynamicBindingPattern`,
`src/ir/dynamic-binding-pattern.ts`); each position supplies only its leaf binder and its source value.

- **Top-level patterns bind script globals.**
  - `module-init-vars.ts`: `listBindsModuleInitGlobals` is the one rule for "the leaves of this list are module-init
    globals": a modelled `var` list (as before) and, under the Prepared producer's model, a top-level `let`/`const`
    statement. `moduleInitBindings` and `isModuleInitGlobalDeclaration` both ask it. `moduleBindingLexicalFlags`
    answers a leaf's flags from its declaration list.
  - `module-binding-script-var-home.ts`: a pattern leaf has the dynamic home (it holds a [[Get]]'s answer, whatever
    the checker types it), under the same startup, function-name and repeated-`var` rules as a named `var`.
  - `module-bindings.ts`: `scriptVarHomeOf` asks the lexical home for a lexical leaf.
  - `module-init-plan.ts`: under the Prepared model a top-level pattern is no gap; `nestedVarBindings` records a
    lexical leaf as `let`/`const` with its TDZ global; `redeclaredScriptVarOrdinals` follows a repeated `var` whose
    first declarator is a leaf.
  - `program-source-globals.ts`: a leaf gets its global like a named declaration.
  - `from-ast.ts`: `lowerDeclarationPattern` binds such a pattern through the existing `moduleLeafBinder`, from a
    literal plan or from the dynamic walker.
- **Array rest** (`dynamic-binding-pattern.ts`, `arrayRest`): a loop over the remaining iterator steps
  (`arrayIteratorStep`, shared with the other elements), each value created on a new realm array by
  `js.object.define-data` (CreateDataPropertyOrThrow, so no setter on `%Array.prototype%` runs). An object rest
  element is ES2018 and stays refused by name.
- **For-of head**: `lowerForOfDynamic` binds a pattern head per iteration through `lowerBindingPattern`. The dynamic
  arm is chosen before the vec-only head checks. A `var` head stays refused.
- **Catch parameter**: planned here as the payload slot read through `lowerBindingPattern`. #7965 landed the object
  pattern case on main on 2026-12-12 while this branch was open; the merge takes main's mechanism unchanged, and an
  array pattern in a catch parameter stays refused by its rule.
- **TypeError of a literal `null`/`undefined` source**: `PatternLoweringHost.typeError` names the maker;
  `emitThrowTypeErrorAlways` takes it like its siblings. On the Prepared dynamic lane it is the realm's contract.
- **Tails**: `isPreparedFallthroughTail` admits a for-of and a `let`/`const` statement, which already lower through
  the ordinary statement emitter. A resource declaration (`using`) stays refused: its disposal is not lowered.

Acceptance:

- Correctness: `tests/issue-7953-prepared-pattern-positions.test.ts` agrees with Node on top-level `var`/`let`/`const`
  patterns (hoisting, repeated `var`, TDZ, a closure reading a leaf), array rest (nested, after elisions, with a
  setter on `Array.prototype`), for-of heads (per-iteration capture) and literal nullish sources;
  it checks that an object rest element and a `var` for-of head are refused by name.
- No ES5 or ES2015 pass is lost.
- Code quality: no second pattern walker; one rule for which leaves are globals; no flag parameters; the ordinary
  pipeline's answers unchanged (its model never reaches the new arms).

## Adversarial review

### Fresh-context review, 2026-12-12: verdict NOT READY, all findings resolved the same day

A review agent with fresh context got the diff and the plan. It found one bug and two quality defects:

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | **Bug.** `isPreparedFallthroughTail` admitted every list that is not a `var` list, so also a trailing `using`: `function g(){ using x = 1; }` compiled without disposal and returned normally where a TypeError is required. `tests/issue-7603-function-tail.test.ts` ("keeps resource declarations outside the ordinary var tail") failed on the branch. | Fixed. The tail admits a `var` list in a regular function and a `let`/`const` list in any (`isLetOrConstDeclarationList`, new in `src/shared/var-declaration-lists.ts` beside `isVarDeclarationList`); a resource list aborts by name again. The #7603 test passes; this issue's test has a new row (a trailing `let`/`const` in a declaration, a function expression and an arrow agrees with Node; a trailing `using` is the named abort). |
| 2 | **Quality.** The realm call "define own data property" (`js.object.define-data` with target, key, value, descriptor word) was spelled a fourth time in `arrayRest`. | Fixed for three of the four sites: `emitDefineDataProperty` (new module `src/ir/define-data-property.ts`) is used by the object literal (`from-ast.ts`), the eval global (`literal-dynamic-code-lowering.ts`) and the array rest. The fourth, `class-values.ts`, is left alone on purpose: the open classes PR #8041 rewrites those exact lines (its `defineElement`), and an edit here would give that PR a `src/` merge conflict. It can adopt the helper when it merges. |
| 3 | **Quality.** The realm TypeError contract name was written as a string in `from-ast.ts` and again as a local constant in `dynamic-binding-pattern.ts`. | Fixed. `REALM_TYPE_ERROR` is exported once beside `RealmTypeErrorContract` (`src/ir/program/dynamic-realm-calls.ts`) and used by both, by `function-declaration-values.ts` and by the legalization's own three uses. |
| 4 | Nit. `module-init-plan.ts`: the "no gap under the Prepared model" condition checks the model inline; use `listBindsModuleInitGlobals`. | Rebutted. That rule also answers yes for a top-level `var` pattern under the ordinary pipeline's model, where main records the gap today. Asking it there would remove a gap the ordinary pipeline still reports, which breaks the plan's "ordinary pipeline's answers unchanged". The inline check keeps the change to the Prepared model only. |
| 5 | Nit. `module-init-plan.ts`: a cast of the declaration order's element to a declaration type. | Fixed. `moduleBindingDeclarationOrder` returns `readonly IrModuleBindingDeclaration[]` (the existing type) instead of `ts.Node[]`; both casts are gone. |
| 6 | Process: record the verdict. | This section and the PR body. |

No second review was requested by the fixing agent: the project lead decides that.

### Earlier self-review with probes

Done on 2026-12-12 by the finishing agent itself with about 50 new Node-agreement probes, before the fresh-context
review above.

What the probes looked for: a wrong value where Node gives another (a miscompile), as opposed to a refusal by name or
the run-time abort.

| Probe group | Result |
| --- | --- |
| Array rest: holes, a fresh array (`r !== v`, `Array.isArray`, prototype), writes to the rest array, defaults nested in a rest pattern | agree with Node |
| Top-level patterns: a closure writing a `let` leaf, TDZ read before the pattern, `var` pattern inside `try`, block-level `let` pattern with a closure, arithmetic on leaves, `for (var [i, j] = …;;)`, nested and computed keys, getter and default evaluation order, hoisted `typeof` of a later leaf | agree with Node |
| Catch parameter (this branch's own lowering, probed before #7965 merged; the merge then took main's mechanism and dropped it): thrown object, array, string, number, caught errors, nested `try`, `finally` | agreed with Node |
| For-of head: `break`/`continue` with labels, a leaf written in the body, `return` in the body, a `null` element (TypeError), at top level, a `let`/`const` pattern as a function's last statement with a closure | agree with Node |
| Refused by name at compile time: a write to a `const` leaf, a `let` leaf shadowed in a block, a closure capturing a top-level `for (let [i] …)` leaf, a `var` for-of head, a `var` leaf sharing its name with a function declaration, a repeated `var` whose first declarator is typed, a `this.leaf = …` write | no wrong value |
| Run-time abort (the Prepared path's designated trap, a test fails and never passes wrongly): an array pattern over a string or a `Map` (the walker's precondition is a realm array, as in #7928), a leaf read through the global object (`this.leaf`, `"leaf" in this`: the realm's "unmodelled %GlobalObject%" abort, the same as for a plain `let` today), a method read from a thrown number | no wrong value |

Findings and resolution:

1. `lowerDeclarationPattern` passed `d.parent` (a catch clause is also a declaration's parent) to
   `listBindsModuleInitGlobals`: a type error. Fixed: it asks `bindingDeclarationList(d)`, the existing answer for
   "the list of this declaration".
2. No probe found a wrong value. The refusals and aborts above are recorded as what remains.
3. Code quality, checked against the plan: one pattern walker (`lowerDynamicBindingPattern`) for all positions; one
   rule for which leaves are globals (`listBindsModuleInitGlobals`); no new module was needed; no flag parameter was
   added; `src/ir/from-ast.ts` grows by 13 lines of wiring, `src/ir/module-bindings.ts` by 2.

Three of the probe groups are now cases of the root test (evaluation order, computed keys, a top-level for-of
pattern, labelled exits, and the two new refusals).

3. Merge with main on 2026-12-12: #7965 (PR #8030) had landed catch object patterns in the same lines of
   `lowerTryStatement`. Resolved by taking main's side whole; the catch cases left this issue's test, which #7965's
   test covers.

## Result

Local IR standalone runs (`TEST262_COMPILER_PATH=ir`, `--target standalone`), 2026-12-12, after the review fixes:
base = main 14024d1ca in a clean worktree, branch = 17683b0f5 (this branch with that main merged). Both sides ran
at the same time on the same box.

| Set | Base pass | Branch pass | Gained | Lost |
| --- | --- | --- | --- | --- |
| 300 ES2015 `dstr` files (the first 300 of the 400-file random list) | 77 | 112 | 35 | 0 |
| 700-file ES5 sample | 611 | 611 | 0 | 0 |
| 1,000-file ES2015 sample | not measured | not measured | | |

The 1,000-file sample was not run (the box was shared by six lanes). No file ended in a load timeout in these runs.

An earlier run on 2026-12-12 (base = main 90e6d1ed0, before #7965 landed, all 400 `dstr` files) gave 93 → 142, 49
gained, 0 lost. The breakdown below is from that run.

Where the 49 gains come from (base refusal of the gained file): top-level pattern 18, for-of pattern head 7,
`let`/`const` or for-of as a function's last statement 7, rest element 6, catch parameter 6, literal
`null`/`undefined` source 5.

Projected on all 4,271 ES2015 `dstr` files this is about +500 passes (an estimate: 35/300 scaled, not a measurement).

What remains in the family (branch refusals in the 400, by size): class methods with patterns (static, generator and
non-simple parameter lists: 118), arrow and function expressions in the non-Prepared closure subset (68), names not
in scope at top level such as `Symbol` (30), assignment patterns (`[a] = v`, also as for-of heads: 24), a `var` head
in a dynamic for-of, object rest (ES2018), and array patterns over iterables that are not realm arrays.

Test: `tests/issue-7953-prepared-pattern-positions.test.ts`.
