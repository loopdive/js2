---
id: 8477
title: "Prepared IR path: a hoisted function that reads a let or const of the code around it"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-24
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: lexical-bindings
goal: ir-full-coverage
sprint: current
depends_on: [8489, 8490]
related: [7554, 8137, 8244, 8385]
---

# #8477 — a hoisted function reads a `let` or `const` of its block

## Problem (measured)

```js
function outer(x) {
  let self = x;
  function inner() { return self; } // refused: identifier "self" is not in scope in outer__closure_0
  return inner();
}
```

With `var self` it compiles. A function declaration's closure is made at entry of its body or block, and
`hoistedBodyNames` (`functions/function-hoisting.ts`) makes cells at entry for `var` names only. A `let` or `const`
binding is made where its declaration stands, so the closure finds none. The same holds for any function that stands
before the end of the declaration it reads: `const f = (n) => n < 2 ? 1 : n * f(n - 1)`.

`ir-all.jsonl` (Prepared run of the whole corpus, 2026-12-21, 48,735 rows): about 20 files show this refusal, in
`Array` and `TypedArray` (`resizable-buffer*`), `language/block-scope` and the TDZ tests of `let` and `const`. That is
a lower bound: a file refused earlier for another reason does not show it. In the census of #8385 (2026-12-22,
ea857f1c8e) it blocks up to 8 of 1,463 files. The pattern is common in ordinary programs, which test262 understates.

A `switch` had two forms of the same gap. A clause that reads an earlier clause's binding was refused (#8137). A case
test that reads a binding of its own block read the outer one of the same name and gave a wrong answer:
`let s = 1; switch (1) { case s: …; default: let s = 5; }` matched, where §14.12.4 throws a ReferenceError.

## Implementation Plan

- **Which names** — `src/ir/functions/entry-lexicals.ts`, read from the syntax and the checker, no emission. The entry of
  a Block or CaseBlock binds a `let` or `const` that an unannotated function declaration of the list names, or anything that stands
  before the declaration's end; in a CaseBlock also one that another clause names. It also says whether a use can
  come before the initialization. That is so for a function made before the declaration, except the one that is the whole
  initializer, and for a function declaration that code before the declaration may call, directly or through another one.
  "Before" follows the evaluation: a pattern's initializer, then its names one after the other. The earliest call of
  each function declaration is found once for a list.
- **The cells** — `src/ir/functions/entry-lexical-cells.ts`, over #8489's shared cells. The declaration writes the cell
  that entry made. Where a use can come first, a second cell holds whether the declaration ran; reads and writes ask it
  and throw. A sentinel in the value is not possible: JS `null` and `undefined` both are values of the carrier. A
  closure captures the second cell next to the first (`closure-captures.ts`).
- **Reuse** — the bodies and blocks call it from `hoistFunctionBody` and `hoistBlockFunctions`, where functions are bound
  already. `runsLater` of `shared-bindings.ts` decides what is a function of its own.
- **Removed** — `crossClauseLexicalRead` and its refusal (#8137), and the read and write of a slot, global or cell that
  compound assignment and `++` each spelled out (`writableStorage` in `from-ast.ts`).

Quality criterion: one rule for which names are bound and one for how their cells are used; `from-ast.ts` does not grow;
no other place knows that a binding can be uninitialized.

## Acceptance

The program above and its block, `const`, loop and `switch` forms agree with Node; a read, write or `typeof` before the
declaration throws a ReferenceError; a program without such a function keeps its bytes.

## Result

Measured against #8490's branch, 2026-12-22, one job, the whole-assembly harness:

- 434 test262 files (the `let`, `const`, `switch` and block-scope directories, and every file with this shape or
  refusal in `ir-all.jsonl`): 251 → 270 pass, none lost.
- 389 ordinary programs against node: 164 → 167, none lost.
- The 805 rows of `scripts/prepared-byte-identity.mts` are unchanged.

A function that its Annex B `var` keeps after the block was left early (`a: { function g() { return k; } break a; let k;
} g()`) throws too: code behind the block counts as code that may come before the declaration.

After the review of 2026-12-22, on main 7220feebbe merged in:

- 38 programs with generators, patterns and functions nothing calls: 18 → 28 agree with node, none lost. The first
  version made each name of a pattern a checked cell when a default of the same pattern read it, which a generator's
  frame cannot hold.
- A constant closure that captures another refused the whole program. main's #8342 (PR 8427) carries it.
- 100 functions that each call the next: the analysis takes 6 ms, before 10.4 s.
- An `await` whose operand has another type than the checker says (`await g()` for a function in the function) threw out
  of the compile, on main too. It is refused.
- A `switch` on a value that is not a number or string and whose clauses hold a function
  (`switch (typeof 1) { case "number": function q() {} }`) has other bytes: the block is entered after the discriminant.

Still refused by name, each also without a hoisted function: a class in a function or block (#7842), a write to a
`const`, and `{ let k; }` below a `k` of the same function where a function names the inner one (#8528).

After the merge of main 0077f74c1a (2026-12-23) a generator's frame holds these cells. Ten programs that keep one across
a `yield` agree with node, the check for the declaration included. main's own rule for a block's name that hides an outer
one (#8244) and this entry step run in one place, `enterBlock`: this branch had replaced the call that main's rule
went into, and without it 51 of 122 programs with a shadowed name were lost.

After the review of 9657aa738a (2026-12-23), four errors of this change and an older one:

- A generator or async function that used a captured binding before its declaration got `undefined`, and its write went
  through. The frame of its body received the binding's cell, but not the cell that says whether it is initialized. It
  receives both now, and a use throws.
- An annotated function (`function g(): number`) is made where it stands, not at entry, and took the typed value of a
  declaration before it. The entry step had made that a dynamic cell, and the function was refused. The entry binds
  only what an unannotated function names (`hasNoAnnotation`, the rule of the all-dynamic signature).
- An annotated function that writes such a binding threw out of the compile. Closures, nested functions and calls now
  pass and bind a capture in one place each (`captureArgument`, `bindCapture`); the function around it is
  refused by name while it is lowered, and the rest of the program runs (a callable contract has no cell).
- A program with such a binding and no closure at all was refused as a whole ("a mutable capture cell needs a closure
  root"). The refusal had no reason left: cell types are reserved on their own. It is gone. A program that takes nothing
  from the native runtime, not even a string, can still be refused, now with "nondefaultable reference widening …"
  (`function t() { if (false) { function g() { x; } } var x = 1; return x; } if (t() !== 1) throw 1;`).
  **Lost against main:** the same program with `let x = 1`, where main never saw the dead function's name.
- **Older, on main too:** a call of an annotated nested function looked its captures up by name where the call stands.
  `const a = x; function g(): number { return a; } { const a = 50; return g(); }` answered 50. The call passes the
  binding that the function captured.

Tests outside this issue's own file:

- `tests/issue-7354-l0c-annex-b.test.ts`: the row that expected the closure-root refusal agrees with node.
- `tests/issue-7354-l0c-function-declarations.test.ts`: the two rows with a use before the `let` agree with node.
- `tests/issue-7354-ty-typeof-comparisons.test.ts`: `typeof` of a `let` before its declaration agrees with node.
- `tests/issue-8137-ir-generator-yield-try.test.ts`: a generator that reads another clause's binding agrees with node.
- `tests/issue-8489.test.ts` loses its row "refuses a closure made before the declaration"; the program agrees with
  node now, as a row of `tests/issue-8477.test.ts`. With main merged in, "a number that becomes a string" agrees too.

After the merge of main `f0ad10e963` (2026-12-24): `await g()` for a function in the function runs, since #8330 types the
answer as the dynamic value. The blocks of a `try` statement and a block
at the end of a function are entered by `enterBlock` too: a script's `try { function g() { … } }` did not make `g`, and a
`let` that it named refused the program. A nested declaration that only dead code would make has no IR, so its `return`
is no longer checked for a dynamic value that flows into a number; main refused that for a `var`.
