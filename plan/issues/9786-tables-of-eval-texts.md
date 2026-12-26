---
id: 9786
title: "Prepared path: many texts of one eval or Function, evals in texts, and parameters shared with the body"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9734, 9754]
related: [9264, 9742, 8490]
---

# Tables of eval texts, evals in texts, and parameters shared with the body

## Problem

With #9754 on main, 27 staging files of test262 that make their texts at run time still stop. Measured on 2026-12-26 on
main 0233303a06, by cause:

- eight call one `eval` or `Function` with 60 to 1,900 texts, which `reached-texts.ts` leaves out;
- two hold `l\u0065t` or `st\u0061tic`, which js2 calls an error in sloppy code too;
- the others are single cases: an eval in a text that asks for `new.target` or `super()`, `Function` in a text, a tagged
  template in a guessed text of `Function`, a block function of a text past a lexical binding or a `with`, and functions
  in a parameter list that share a parameter or `arguments` with the body.

## Implementation Plan

- **`eval/expected-texts.ts`**: `if (value === "a") return …;` in sequence instead of nested conditionals, and over 64 texts
  the halves of a search, since every pass over the code recurses as deep as it nests. The limits per file
  (`reached-texts.ts`) count the texts that make functions, whose cost is memory.
- **`compiler/early-errors/node-checks.ts`**: an escaped `let` is an error in strict code only (§12.7.2).
- **`eval/nested-eval-texts.ts`**: `Function` with constant texts in a text; an eval in a text sees what the code around its
  caller allows (`shared/eval-text-callers.ts`).
- **`eval/eval-name-places.ts`**: two more places of a name, `lexical` and `past-with`, instead of a refusal of the text.
- **Parameters** (`ir/functions/parameter-entry-bindings.ts`, `function-hoisting.ts`): a parameter that a function in the
  list shares with code that writes it lives in a cell from the start of the list on, as one that is read in its TDZ
  does. A `var` or a function of the body with its name has a binding of its own (§10.2.11 step 28). This takes the place of
  three refusals: a written parameter in a closure of the list, one that is read in its TDZ, and a function declaration
  named as a parameter of a list that is not simple.
- Quality criterion: one table for `eval` and `Function`; the parameter cases reuse the cells of #9742 and no new kind of
  binding appears.

## Result

Measured on 2026-12-26 on main 1b66e99256 with this change, with the runner of
`tests/test262-chunk-dynamic.test.ts` on the IR path (1 GB per worker).

- 566 changed and related files: 547 pass. 17 more staging files than on main, and none that passes on main fails.
- Of 3,948 test262 files that name `eval` or `Function`, the written program differs for 208, which were all run.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- `tests/issue-9786-*.test.ts` compares 109 programs with Node. Older tests that expected a refusal of these programs
  (7926, 7961, 8489, 8900, 9193) now compare the answer.
- `strict/10.4.2.js` passes as sloppy code only: the strict run of the test runner makes the harness strict too, where its
  `completesNormally("010")` is false in Node as well.

Also corrected: a `var` of an eval in the body of a function whose parameter list has expressions is a binding of its own,
also where a parameter has its name (`f = (a, b = 1) => { eval("var a"); return a; }` answers `undefined`); and
`const { let } = o` is an early error.

Found beside it, each for an issue of its own:

- A function that returns fields of some 70 or more object literals makes an invalid module ("subtyping depth is
  greater than allowed"). The same on main.
- A `switch` with 1,024 cases overflows the stack of `constant-fold.ts`.
- A program that deletes or replaces a global function (`delete eval`, `globalThis.parseInt = f`) does not compile.

Left open: `destructuring-array-default-simple` (840 programs, 1.3 GB, where a test may use 1 GB), `regress-610026` (a text
of 4 MB), `regress-428366` and `extensions/recursion` (a deleted or replaced `eval`), `regress-636364` (`this` of another
realm's function) and `module-source-prototype-chain`. A function whose parameters
are all numbers keeps the refusal of a written parameter in a closure of its list.
`strict/10.4.2.js` stays open for its strict run (above), and `syntax/yield-as-identifier.js` passes with issue 9773.
