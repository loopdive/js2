---
id: 9812
title: "Prepared path: programs that delete, replace or declare a global function"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9786]
related: [8213, 9347, 9567]
---

# Programs that delete, replace or declare a global function

`delete eval`, `globalThis.parseInt = f; parseInt("3")` and `function isNaN(n) { … isNaN(n - 1) … }` did not compile:
the realm seeds each global function as a property of the global object, but a bare name of one was either the built-in
itself or nothing. The constructors (`delete Array`, `Math = 3`) already had the third answer, the property.

## Implementation Plan

1. `src/ir/realm/builtin-global-binding.ts`: a global function that a write or `delete` names is _live_, as the
   constructors are (#8762). So `unboundGlobal` answers "the property of the global object" for reads, calls, `typeof`
   and `delete`, which all have their lowering already. One new question, `replacesGlobalFunction`.
2. `global-function-values.ts`: such a name is no longer _pinned_ (the call that kept the built-in's plan beside a write).
3. `declared-global-keys.ts`: the property may be missing (a `delete` counts as a write), so the realm knows the object's own keys then.
4. `nested-eval-texts.ts`: the script's own `eval` runs no text, also where a text calls it.
5. `source-plain-objects.ts`: a call of the name goes through a value, so the realm holds the callable functions.
6. `src/checker/program-type-checker.ts`: TypeScript takes a Script's `function isNaN() {}` for one more overload of the
   library's declaration, which comes first. About 30 places ask a symbol for its declaration, so the symbol is put
   right once, where the checker is made, and none of them changes.

7. `src/ir/eval/trial/`: the trial run knows a RegExp literal (`source`, `flags`, its text), well-known symbols as keys
   of members, and the values of an iterator whose `next` the program wrote as a function (`handedOut`, one value per
   round; used by spread, `for`-`of` and `Array.from`). `membersOf` takes the place of a second function that listed keys.
   It is here because one more pull request for two files is not worth a round of the queue.

Quality criterion: no new arm in lowering, and no place that reads a symbol has a special case.

## Result

Measured on 2026-12-26 on the branch of issue 9786 with this change, main 1b66e99256 beside it:

- `staging/sm/regress/regress-428366.js` passes. Of the 73 test262 files that write, delete or declare a global function
  of the library, no other verdict changes but `recursion.js` (below).
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- `tests/issue-9812-replaced-global-functions.test.ts` compares 21 programs with Node; 15 of them did not compile.
- `built-ins/RegExp/prototype/source/value-u.js` and `language/expressions/call/eval-spread.js` pass. Of the 7,552
  test262 files that name `eval`, `Function` or a constructor, the trial run sees other texts in four: these two,
  `source/value.js` and `staging/sm/RegExp/escape.js`, and all four pass.

Not followed: an iterator that a generator makes, and one that a pattern (`var [text] = iterator`) takes apart.

Left open: beside a script's own `function eval`, a direct `eval(…)` in a text of `Function` does not compile; `sm/extensions/recursion.js` compiles now, but needs a `catch` for the stack overflow that the engine raises
(`function e() { e(); } try { e(); } catch (x) {}` stops the program). `var parseInt; parseInt("12")`, `class escape {}` and a block function of such a name at the top of a
Script are refused as before. An access of a declared function by its key
(`function isNaN() {} this.isNaN()`) stops as before.
