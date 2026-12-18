---
id: 8151
title: "Prepared function declarations build their own arguments object (mapped/unmapped, callee from the home)"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
assignee: ttraenkler/arguments
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: arguments-object
goal: ir-full-coverage
sprint: current
parent: 7350
related: [7562, 7717, 7926, 7963, 8038]
---

# #8151 — a function declaration's arguments object on the Prepared path

On the Prepared IR path (`TEST262_COMPILER_PATH=ir`) a function expression with a use of `arguments` that no entry
frame serves (the object returned or stored, `arguments.callee`, a `length` write, a write beyond the formals) builds
an ordinary arguments object at entry (`js.object.create-arguments`, #7963). A function declaration with the same body
refused: `ir/from-ast: arguments object beyond arguments.length (<fn>)`, so its body became the run-time abort. A
declaration nested in a function (lifted as a closure) built no frame at all and failed with
`identifier "arguments" is not in scope`.

## Implementation Plan

Measured 2026-12-18 on main `8fabe1580` (own base worktree), `prepared-census.mts --harness real`, list
`.tmp/family.txt` (49 ES5 files: every non-pass row whose abort names `arguments`, plus all of
`language/arguments-object/`): 18 pass; 26 fail with the refusal above, 2 with the nested-declaration scope error, 1
compile error from an over-arity call to a refusing declaration (`call to f1 has 5 args, expected 0`).

Target structure (no new module, no parallel representation):

- `analysis/ast-scope.ts`: `mappedArgumentNames` / `materializesStableArguments` accept a function declaration with a
  body. The shared predicate `buildsArgumentsObject` says when the entry builds the object: an `"other"` use, or any
  use in a nested declaration (`isNestedDeclaration`, now shared with `argumentsUsePlan`).
- `arguments-object.ts`: `closureArgumentsObject` becomes `entryArgumentsObject`, taking the callee as a thunk; the
  closure passes its own `__self`, a top-level declaration (`declarationArgumentsFrame`) the function object its home
  holds. The refusal stays for a declaration without a home.
- The home: `declarationsReadAsValues` gives a declaration that builds its object a home when `declarationValues`
  could make one (dynamic formals, a module-init, a sole declaration of its name); otherwise the body refuses as before.
  The generator-only `generatorFunctionObject` option becomes the general `ownFunctionObject` (#8038's generator start
  and this issue's `callee` read the same home).
- `direct-call-arity.ts`: an over-arity direct call of such a declaration publishes its extras.
- `function-hoisting.ts`: `functionMutations` gives a formal the sloppy object maps no slot (its cell is the binding);
  the closure path's own copy of that check is removed.

Quality acceptance: one arguments-object construction for closures and declarations; no new module; the generator
home and the callee home are one option; no slot is allocated for a mapped formal on either path.

## Result

Family list `.tmp/family.txt` (49 files), base `8fabe1580` → branch: **18 → 44 pass**. Remaining: two
`Function(…)` constructor files (other lane), `Function.arguments_1` (built-in values lane),
`10.6-13-a-3.js` (`arguments.callee.caller` is `null` by #7489's design, the test needs `undefined` or the caller).

Other failing ES5 files that use `arguments` (`.tmp/uses-args-extra.txt`, 154 files, branch vs the same files on the
base worktree): 5 more pass (`Object/getPrototypeOf/15.2.3.2-2-28`, `Object/keys/15.2.3.14-3-4`,
`statements/function/S13_A11_T3`, `S13_A11_T4`, `S13_A15_T5`), none lost.

Test: `tests/issue-8151-declaration-arguments-object.test.ts` (Prepared vs node agreement: identity, callee, extras,
length writes, deletes, enumeration, prototype, mapped vs unmapped, strict callee accessor, nested and recursive
declarations, construct and dispatched calls). Updated: #7562's and #7717's rows that pinned the old refusals (`typeof
arguments`, a direct call of such a declaration, nested declarations `o`/`p`) and the generator tests' home option.

Guards (branch vs the lead's base files, every loss re-run alone): ES5 `es5-guard1500.txt` 0 lost; ES2015
`es2015-guard600.txt` 0 lost.
