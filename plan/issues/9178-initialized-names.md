---
id: 9178
title: "Reads of top-level names without a check that their declaration has run"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 9099, 9165]
assignee: "ttraenkler/claude-unproven-types"
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Reads of top-level names without a check that their declaration has run

## Problem

Every read of a `let`, `const` or class at the top of a file, from inside a function, first asks a flag whether the
declaration has run, because a read before it throws a ReferenceError. In a scheduler with seven classes and twelve
`const` numbers such as `const HELD = 4`, the hot methods consist of these questions for a good part.

[9099](9099-sealed-values.md) reads a `var` that only its initializer stores in as the number itself. A `const` has no
recorded store, so it never counted. A `let` that is stored in once **after** its initializer did count, and
was read as its first value: `let count = 1; function f() { count++; return count; }` gave 1 where the engine gives 2.

## Implementation Plan

- `names.ts` already asks the clock ([8944](8944-known-types.md)) for each read of a top-level `var` whether it can run
  before the declaration. It asks the same for each read of a `let`, `const` or class, and remembers the answer for
  that place in the code. `isInitialized`: the place reads, and never before the declaration, in a program without
  `eval` or `with`. A place that only stores, or that nothing is known to run, keeps its check.
- `hasOneValue` replaces the wrong use of `isWrittenOnce` in `onlyValue`: a `var` with its one store, or an initialized
  lexical name with none.
- `SealedSites.isInitialized` hands the fact to the one place in `from-ast.ts` that reads a module binding, which passes
  `omitTdzReadCheck`, as the code after a module's own initializer already does. No new way to read.
- Writes keep their check.

Acceptance: the same answers as the engine for reads before and after the declaration; no second mechanism next to
`omitTdzReadCheck` and the clock.

## Result

- The scheduler: 50 to 44 ms (best of 9, two modules), 101,706 to 98,299 bytes.
- `tests/issue-9178-initialized-names.test.ts`: reads that throw in functions, initializers, getters, callbacks of
  built-ins, static fields and jobs that run while the file awaits; constants; other modules.
- 90 random programs with declarations and calls in random order answer as the engine does.

After the merge with main (2026-12-25), which brings gains of its own, all steps to here together, two modules, best of 9:

| Program | V8 | before 9150 | now |
| --- | --- | --- | --- |
| scheduler with seven classes | 12.6 | 589 | 34.9 ms |
| binary trees | 3.5 | 60 | 3.2 ms |
| six shapes with one method | 2.2 | 12.4 | 4.5 ms |
| five bodies of seven Numbers in an array | 1.2 | 79 | 6.0 ms |

## Review

An agent with fresh context found three wrong answers in the first version, all fixed and in the tests:

- An assignment to a `const` before its declaration threw a TypeError instead of a ReferenceError. The fact was one per
  name; it is one per place that reads now, which also keeps the check in code the analysis never saw run.
- The analysis did not know what `new.target` and `arguments.callee` give, so it missed the functions called through
  them. `new.target` is the `constructor` of `this` now, and `callee` the function itself.
- The getters of a descriptor's `enumerable`, `configurable` and `writable` did not count as run.

The last two also concerned a `var` that such code reads early. Its three remarks on structure are applied: no logic in
a destructuring default, no mixed meaning of `#readBefore`, one lookup of the symbol.

## With the row of issue 9117

The pull request also lands the row of issue 9117, with one fix that the row got later (`c7322767d4`): a method that direct
calls run gives the type that the facts prove, also where a JSDoc comment names another one. The program trapped.
