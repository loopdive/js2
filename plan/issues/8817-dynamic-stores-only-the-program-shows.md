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
- a local of several types that the checker narrows (`let u = c ? "a" : 1; if (typeof u === "number") n = u`).

#8696 (PR 8669) does not close these: its rule is about a `Math` whose members fold, and there they do not.

## Implementation Plan

- `source-dynamic-provenance.ts`: the `in-function` question asked no program-wide question, because the program-wide
  answers could not be asked inside the locals' solution. #8633 put all of them in one least fixpoint, so it now asks the
  two that are exact: a global's home and a function's result contract.
- The two callbacks of `source-dynamic-contracts.ts` stay the only authority on contracts: the result one now also answers
  for a closure, by `allDynamicClosure`, as the parameter one already did.
- A pristine built-in is no longer a "typed receiver": from-ast answers every call and read of a member of one through
  the dispatcher, except what `answersNumber` names first. Measured over 24 members, with and without folds.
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

## Left open

- regexp does not run yet. `runBlock11` holds 417 `sum +=` statements, and each `s.replace(re, "")` on a dynamic receiver
  is written in place, about 5 KB: the function gets 62,794 locals, over the engine's limit of 50,000. With PR 8712
  (#8757, locals share slots) merged in locally, regexp's setup, one run and teardown complete. The compile still takes
  almost three minutes.
- `n = s.charCodeAt(0)` with an annotated `s: string` is still refused by name: some lowerings answer it typed
  (`matchProvenCharRead`), so widening would box a number.
- `n = num(1)` with an imported `num` whose result is a number is still refused by the flow rule: `callCarries` takes every
  imported function's result for dynamic.
- A store that aborted could hide a gap of the program: `n = String.fromCharCode(65).length` in a program without any
  function value now ends at compile time ("physical setup cannot be materialized"), as the same call elsewhere does.
