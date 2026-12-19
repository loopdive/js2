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

## Review

Adversarial review (fresh context, 2026-12-18). Each finding and its resolution:

1. **Blocker: stale pins in `tests/issue-7717-prepared-computed-arguments.test.ts`.** "Uses the entry frame does not
   serve" expected eight refusal rows; on this branch only `r` (the read inside an arrow) still refuses, and `w`, `d`,
   `s`, `p`, `l`, `o` and the expression `e` agree with node. The row now pins `r`'s refusal alone, and a new
   node-agreement case covers the other seven (the reviewer's probe). The `arguments[k]`-with-a-default-formal
   classifier row expected `other` and got `indexed`, on the base as well: the read is served by the unmapped entry
   frame, so `indexed` is right. The row is re-pinned and a node-agreement case (`f()`, `f(1, 4)`, `f(0, 9)`) added.
2. **Should-fix: duplicated "sole declaration" test.** `buildsArgumentsWithHome` counted every function declaration
   of the name, `declarationValues` skipped Annex B block functions. Both now call one predicate,
   `hasSecondDeclaration` (`function-declaration-values.ts`), the Annex B rule included. The reviewer's Annex B probes
   (`function f` plus a block `function f`) still end at the run-time abort, as on the base.
3. **Nit: the refusal now runs after parameter setup.** Intended: whether the body refuses depends on whether the
   entry builds the object, decided with the frame. Only the label of a body that also demotes for another reason
   can change. `pnpm run check:ir-fallbacks`: OK, no bucket grew.
4. **Nit: `unselected && ownFunctionObject`.** Only the Prepared producer (`unselected: true`) sets
   `ownFunctionObject`; the check is now `options.ownFunctionObject` alone. `unselected` stays in the `Pick` for
   `refuseArgumentsObjectUse`.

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

Re-measured after the review fixes (2026-12-19, `--jobs 1`): family 18 → 44 pass (unchanged); ES5 guard
1,257 → 1,289 pass of 1,500 vs `main.jsonl`, 0 lost; ES2015 guard 327 → 356 pass of 600 vs `es2015-base600.jsonl`,
0 lost.
