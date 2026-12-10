---
id: 7953
title: "Prepared IR path: binding patterns in every declaration position, array rest (ES2015 §8.6.2, §14.3.3)"
status: done
assignee: ttraenkler/claude-es2015-patterns
created: 2026-12-09
updated: 2026-12-09
completed: 2026-12-09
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
# 2026-12-09: src/ir/from-ast.ts +17: the wiring of three positions into the one pattern walker (a module-global
# binder for a top-level pattern, the pattern head of the dynamic for-of, the catch parameter). The walker itself is
# src/ir/dynamic-binding-pattern.ts. src/ir/module-bindings.ts +2: one rule in `scriptVarHomeOf` (a lexical pattern
# leaf asks the lexical home classifier), which belongs to the resolver that already asks it.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/module-bindings.ts
---

# #7953 — Binding patterns in every declaration position on the Prepared path

## Problem

#7928 lowered binding patterns over dynamic values, but only inside functions and only where the pattern is a
`var`/`let`/`const` declaration or a parameter. The remaining refusals, measured 2026-12-09 on main a9df2da8d (local IR
standalone run of `/home/user/es6/dstr-400.txt`, 400 random files of the 4,271 ES2015 `dstr` files; 92 pass):

| Refusal | Files of 400 |
| --- | --- |
| "whole-program binding pattern requires the existing destructuring producer" (a top-level `var`/`let`/`const` pattern) | 20 |
| for-of head pattern over a dynamic value ("array-pattern head needs an indexable vec", "destructuring init not in slice 6", for-of as a function's last statement) | 14 |
| "destructuring catch param not in slice 9" | 6 |
| "rest element in a dynamic binding pattern" | 6 |
| `__new_TypeError has no Prepared intrinsic` (a pattern over a `null`/`undefined` literal) | 5 |
| a `let`/`const` declaration as a function's last statement | 4 |

Assignment patterns (`[a] = v`, 24 files with the for-of heads that are assignment targets) are a separate
mechanism: #7955.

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
- **Catch parameter**: the payload slot read as the dynamic value, then `lowerBindingPattern`.
- **TypeError of a literal `null`/`undefined` source**: `PatternLoweringHost.typeError` names the maker;
  `emitThrowTypeErrorAlways` takes it like its siblings. On the Prepared dynamic lane it is the realm's contract.
- **Tails**: `isPreparedFallthroughTail` admits a for-of and a `let`/`const` statement, which already lower through
  the ordinary statement emitter.

Acceptance:

- Correctness: `tests/issue-7953-prepared-pattern-positions.test.ts` agrees with Node on top-level `var`/`let`/`const`
  patterns (hoisting, repeated `var`, TDZ, a closure reading a leaf), array rest (nested, after elisions, with a
  setter on `Array.prototype`), for-of heads (per-iteration capture), catch parameters and literal nullish sources;
  it checks that an object rest element and a `var` for-of head are refused by name.
- No ES5 or ES2015 pass is lost.
- Code quality: no second pattern walker; one rule for which leaves are globals; no flag parameters; the ordinary
  pipeline's answers unchanged (its model never reaches the new arms).

## Adversarial review

PENDING

## Result

PENDING
