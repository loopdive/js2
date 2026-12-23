---
id: 8544
title: "35 root tests on main fail: their expectations predate later Prepared-path work"
status: ready
created: 2026-12-22
updated: 2026-12-23
priority: medium
feasibility: easy
reasoning_effort: low
horizon: s
sprint: Current
task_type: bugfix
area: testing
language_feature: n/a
goal: ir-full-coverage
related: [7350, 7579, 7692, 7707, 8004, 8393]
---

# #8544 -- 35 root tests on main fail with expectations that are out of date

## Problem

On main e5731fa4c2 (2026-12-22) 35 tests in five files fail. **None of them shows a wrong answer.** No check runs
them: the pre-push hook takes only the root tests a branch changed, and the merge queue runs the equivalence tests and
test262 (#7707 describes the gap).

I ran nine files that touch writes to realm members, not the whole suite, so there may be more. The two failures in
`issue-7981` belong to #8393.

## The tests

Checked on main fa8a250c62 where a program is named: it was run and compared with node.

| File | Test | What happens now | Kind |
| --- | --- | --- | --- |
| `issue-7350-slice1-expando-escape` | `Object.values = f refuses by name` | runs, answers as node | out of date |
| `issue-7350-slice1-expando-escape` | `Math.abs = f refuses by name` | runs, answers as node | out of date |
| `issue-7350-slice1-expando-escape` | `Number.isNaN(1) after a destructuring target refuses` | still refuses, with the text "dynamic operation Number.isNaN is not …" | out of date (text) |
| `issue-7692-computed-key-absent` | `a read past a left-out member to a property the chain holds further on` | does not abort, answers as node ("function") | out of date |
| `issue-7579-array-literals` | `refuses bind` | runs, answers as node | out of date |
| `prepared-unresolvable-updates` | `refuses an assignment that may create the subsequently updated global` | runs, answers as node | out of date |
| `prepared-unresolvable-reads` | `checks all script files before declaring a name absent`, 29 rows | `absentProgramGlobal is not a function` | tests a removed function |

The 29 rows call `absentProgramGlobal`, which #8004 (9c20d60e48) removed: a name nothing binds now reads the global
object at run time instead of being proven absent. The rows, by their second script:

- `(class missingOperand {})`
- `(function missingOperand() {})`
- (an empty second script)
- `Object.assign(Object.prototype, { missingOperand: 1 });`
- `eval("var missingOperand");`
- `function owner() { function nested() { var missingOperand; } missingOperand=2; }`
- `function owner() { var missingOperand; function writer() { missingOperand=1; } }`
- `function owner() { { function missingOperand() {} } missingOperand=2; }`
- `function writer() { class Local { static { var missingOperand; } } missingOperand=2; }`
- `function writer() { globalThis.missingOperand=1; }`
- `function writer(missingOperand) { missingOperand=1; }`
- `function writer(x=(missingOperand=1)) { var missingOperand; }`
- `if (true) { function missingOperand() {} }`
- `let missingOperand;`
- `missingOperand = (missingOperand);`
- `missingOperand = 1; missingOperand = missingOperand;`
- `missingOperand = 1;`
- `missingOperand = missingOperand;`
- `missingOperand = other = missingOperand;`
- `this["missing" + "Operand"] = 1;`
- `try {throw {}} catch ({missingOperand}) {}`
- `var missingOperand = 1; missingOperand = missingOperand;`
- `var missingOperand;`
- `var object = {}; object["constr" + "uctor"];`
- `var object = {}; var index = 0; index++; object[index];`
- `with ({}) { missingOperand = missingOperand; }`
- `{ let missingOperand = 1; }`
- `{ let missingOperand; {function missingOperand(){}} } {function missingOperand(){}}`
- `{ let missingOperand; {function missingOperand(){}} }`

## Two more files (2026-12-23)

They fail on main as well. The cause was not looked into, so whether they are out of date is open.

| File | Test | What happens now |
| --- | --- | --- |
| `issue-3527-prepared-async-any-carrier` | all 24 rows | "unsupported type in Phase 1 (suspend)" for each; #7853 left 8 of them red on purpose |
| `issue-3518-native-realm-source-integration` | `restores source invocation state while rethrowing the actual captured source payload/tag` | refused: "a dynamic value flows into number without a conversion (ReturnStatement)" |

## Implementation Plan

1. `Object.values = f`, `Math.abs = f`, `bind`, the missing global that is assigned and then updated, and the read past
   a left-out member become `agreesWithNode` rows in their files.
2. The row with the destructuring target takes today's text of the refusal.
3. The 29 rows go, with the import. Before that, check that `issue-8004-prepared-unbound-globals.test.ts` runs a
   program for each kind of writer they list (a second script that declares, assigns, or writes `globalThis`), and add
   the ones it lacks as programs compared with node.
4. No source changes. If a program turns out to answer otherwise than node, it gets an issue of its own.

Acceptance: the five files pass; no expectation is loosened to "refuses or runs".
