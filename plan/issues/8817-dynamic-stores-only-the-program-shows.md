---
id: 8817
title: "Prepared path: a number local that takes a value only the whole program shows to be dynamic aborts its function"
status: done
created: 2026-12-23
updated: 2026-12-24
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
carrier (got dynamic)`. #8049 widened the local where its own function shows the dynamic value. #8856 (PR 8703), merged while this
branch was under review, closed most of what was left: a script `var` in its dynamic home, the results of functions and built-ins,
a member of what `new` makes. Refused on main 5bbb7fae62 were still:

- a member of a class's or an object literal's `this`, or of a Script's top-level `this` (`t += this.w`, `n = self.w`, `n = this`):
  #8856 takes only the `this` of a function;
- a local of several types that the checker narrows (`let u = c ? "a" : 1; if (typeof u === "number") n = u`), also from
  `||`, `&&` and `??`;
- a member of the realm's own object that does not fold, or is read through a local (`n = Object.length`; `var m = Math; n = m.PI`).

## Implementation Plan

- **Module:** `src/ir/dynamic/source-dynamic-provenance.ts`, in the walk that both questions share. No change in from-ast.
- `DYNAMIC_KINDS`: the kinds of expression from-ast always lowers as the dynamic value, one table instead of the predicate
  `isRealmValue`, the special cases for an object literal and `new`, and `isAmbientThis`. `this` is one of them whoever binds it,
  because from-ast reads every `this` through `environmentRead`.
- `joinCarries`: one rule for `?:` and the operators that yield an operand. Values of several JavaScript types have no typed slot
  (`joinsTypes`; a `+` is not asked for its type, which would type a long sum once per operand).
- The realm's own object is the dynamic value whatever its name; this replaces the rule for the typed array constructors.
- Removed: `isAmbientThis`, whose only user was the provenance.

### Acceptance

- Correctness: the programs above answer what node answers; a store that is a number keeps the local an f64.
- Quality: no new module, no second list of built-ins, fewer predicates than before.

## Result

Measured 2026-12-24 against main 685d94bc61.

- `scripts/prepared-byte-identity.mts`, 805 programs: none changes.
- On that main four of the eight tests fail: `n = math.PI`, `n = Object.length`, a static block's `n = this.size`, a narrowed local.
- Main now also gives an integer local an i32 (#8891); two of the slots the test reads are i32 on main too.
- 2026-12-23: Octane crypto, richards and deltablue compile without a function compiled to an abort, initialize, run and tear down.
- The tests of #7687 and #8049 that read the names of locals or expect a refusal of `super` (two each) fail with and without
  this change, with the same output.
- `tests/issue-7354-h-script-var-dynamic-home.test.ts` pinned the abort of `t = x` with a script `var` `x`, which #8856 removed; the
  row now compares the program with its answer.

## Review (2026-12-23, of the branch before #8856 landed)

Two reviews found that a built-in held by a variable, a member of an instance, a class's `this` and the types joined by `||` and
`&&` aborted; all four are tested. The first version also split the provenance into three modules. With #8856 on main the
remaining change is small enough to do without them, so they are gone.

## Left open

- `n = s.charCodeAt(0)` with an annotated `s: string` is refused by name: some lowerings answer it typed
  (`matchProvenCharRead`), so widening would box a number.
- A local annotated with a type that is not primitive, read where the checker narrows it to a number, is refused by name. So is a
  widened local returned as an annotated `number`.
- A global function read as a value (`var p = parseInt`) is refused by from-ast, whatever is done with it (#8814).
