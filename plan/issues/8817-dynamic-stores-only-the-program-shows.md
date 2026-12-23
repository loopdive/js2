---
id: 8817
title: "Prepared path: a number local that takes a value only the whole program shows to be dynamic aborts its function"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: variables
goal: ir-full-coverage
sprint: current
related: [7687, 8049, 8391, 8633, 8696, 8757]
---

# #8817 — `var log = 0; log += Math.log(x)` aborts its function

## Problem

On the Prepared path a function-level local created with a number, and later stored a value that from-ast lowers as the
dynamic value, compiled to a run-time abort: `assignment to "x" (f64) got dynamic` or `compound assign RHS has no numeric
carrier (got dynamic)`. #8049 widened the local where its own function shows the dynamic value. Refused were:

- a script `var` in its dynamic home, and a member of one (`t = x`, `t += table.a`);
- the result of a function: nested, an expression, an arrow, rewritten (`sum += Exec(re, s)`; Octane regexp);
- a member of a built-in: `Math.max(…)` where the program may write a member of `Math` by a key it computes (every Octane
  driver, `log += Math.log(…)`; crypto's `bnpMultiplyUpperTo`), `Object.keys(o).length`, `Date.UTC(…)`, `Object.length`;
- a value of the checker's error type, which is not its `any` (`n = new P(3)`, `P = space.Point`; Octane box2d);
- a built-in called through a variable (`var m = Math.floor; x = m(2.5)`), and a member of a local created by `new`
  (`var a = new Array(4, 5); x = a.length`), both found by the review;
- a local of several types that the checker narrows (`let u = c ? "a" : 1; if (typeof u === "number") n = u`).

#8696 (PR 8669) does not close these: its rule is about a `Math` whose members fold, and there they do not.

## Implementation Plan

- `source-dynamic-provenance.ts`: the question about a local's stores asked no program-wide question, because the program-wide
  answers could not be asked inside the locals' solution. #8633 put all of them in one least fixpoint, so it now asks the
  two that are exact: a global's home and a function's result contract.
- The two callbacks of `source-dynamic-contracts.ts` stay the only authority on contracts: the result one now also answers
  for a closure, by `allDynamicClosure`, as the parameter one already did.
- A pristine built-in is no longer a "typed receiver": from-ast answers every call and read of a member of one through
  the dispatcher, except what `answersNumber` names first. Measured over 24 members, with and without folds.
- Two modules carry the leaves of the walk, so that `source-dynamic-provenance.ts` keeps bindings, operators and the
  fixpoint: `source-dynamic-answers.ts` (what a call, a member read, a construction or a literal answers) and
  `source-number-answers.ts` (what from-ast lowers to a number whatever it reads).
- No change in from-ast, no second list of built-ins.

### Acceptance

- Correctness: the programs above answer what node answers; a store that is a number keeps the local an f64.
- Quality: one walk, one authority per contract, no new predicate where one exists.

## Result

Measured 2026-12-23 against the merge train 91639884a5.

- Octane functions compiled to an abort, before and after: box2d 9 → 0, crypto 4 → 0, regexp 4 → 0, richards, deltablue
  and splay 3 → 0 each.
- The locals from-ast widens, listed for crypto, richards, deltablue and splay before and after: the only new ones are the
  locals of the functions that aborted (`log` three times in each, and `i` in crypto).
- `scripts/prepared-byte-identity.mts`, 805 programs: one row changes, 41, the script `var` stored in a local, which
  aborted before.
- Run time, the best of five interleaved runs on a loaded box, in µs before / after: richards 3788 / 3804, deltablue
  10997 / 11056, splay 14082 / 9819 (noise: its hot code is the same), crypto 275777 / 279707.

## Review (2026-12-23)

| finding | outcome |
| --- | --- |
| A1: `var m = Math.floor; x = m(2.5)` aborts | fixed: a function without a body, called by anything but its own global name, answers what its callee is. The realm's own object held by a variable counts too (`var n = Number`, `var m = Math; x = m.PI`), by one rule that replaces the one for typed array constructors |
| A2: a member of a local created by `new` aborts | fixed: an instance and a regular expression literal are values the realm makes, as an array literal was |
| A3: the docs claim more than holds | the headers of `source-dynamic-locals.ts` and `source-dynamic-answers.ts` list what is covered and what is still refused |
| A4: `callCarries` and `calledFunctionCarries` | one `callCarries(call, question)` |
| A5: the name `in-function` | `lowers-dynamic`: from-ast lowers the value as the dynamic value |
| A6: no test for a rewritten binding | `callsNumberOnly`: a function that returns a number, rewritten to one that returns a string. It aborts without the `callReadsBinding` check; the older `rewritten` case did not show it |
| A7: `sourceDynamicProvenance` is too long, its callbacks differ | the two modules above; both callbacks come from one `dynamicContracts`, which picks the contract by the kind of function once. A nested declaration's parameter now has the closure contract that from-ast gives it |
| A8: `isOfSeveralTypes` is too wide | `joinsSeveralTypes` takes a conditional only, and only the `lowers-dynamic` question asks it |

Measured on main 179b35d1bd with this branch: `scripts/prepared-byte-identity.mts`, 805 programs, still changes row 41
alone. richards, deltablue, crypto and splay compile to the same bytes before and after the review's changes, without an
abort.

The same comparison holds on main 2cd4ebd567 (row 41 alone). There, two tests of `issue-7687-local-storage-join` and two of
`issue-8049-prepared-dynamic-widening` fail with and without this branch, with the same output: they read the names of
locals that now share a slot (#8757), or expect a refusal of `super` that main no longer gives.

## Second review (2026-12-23)

| finding | outcome |
| --- | --- |
| B1: a member of a class's `this` refuses the whole program (`t += this.w`, `n = self.w`, `n = this.w.length`, in a constructor too) | fixed: from-ast reads every `this` as the dynamic value (`environmentRead`), so `this` is one of the kinds that lower to it, whoever binds it. That also closes an object literal's method, a Script's top level, a generator, a static block, a field's arrow and `n = this`. `isAmbientThis`, whose only user this was, is gone |
| B2: locals of several types are seen through `?:` and `??` only | fixed for `\|\|`, `&&`, `??` and their assignments: one `joinCarries` answers the conditional and the operators. An annotated local (`let u: string \| number`, `any`) stays refused by name; the header of `source-dynamic-locals.ts` lists it with the other gaps |
| B3: `lowersDynamic` names an input and an output | the output is `leafLowersDynamic` |

Measured on main 645a718e00: `scripts/prepared-byte-identity.mts`, 805 programs, still changes row 41 alone.

## Left open

- A global function read as a value (`var p = parseInt`) is refused by from-ast ("identifier is not in scope"), whatever is
  done with it.

- regexp compiles without an abort and its setup, runs and teardown complete, now that locals share slots (#8757, on
  main). The compile takes 176 s.
- `n = s.charCodeAt(0)` with an annotated `s: string` is still refused by name: some lowerings answer it typed
  (`matchProvenCharRead`), so widening would box a number.
- An annotated local that is not of a primitive type, read where the checker narrows it to a number, is still refused by
  name (B2). So is a widened local returned as an annotated `number`; a class method with any annotated `number` result
  is refused whatever it returns, as on main.
- `n = num(1)` with an imported `num` whose result is a number is still refused by the flow rule: `callCarries` asked
  `may-carry` takes every imported function's result for dynamic.
- A store that aborted could hide a gap of the program: `n = String.fromCharCode(65).length` in a program without any
  function value now ends at compile time ("physical setup cannot be materialized"), as the same call elsewhere does.
