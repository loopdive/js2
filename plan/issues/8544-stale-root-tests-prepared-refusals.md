---
id: 8544
title: "35 root tests on main fail: their expectations predate later Prepared-path work"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-22
priority: medium
feasibility: easy
reasoning_effort: low
horizon: s
sprint: Current
task_type: bugfix
area: testing
language_feature: n/a
goal: ir-full-coverage
related: [7350, 7574, 7579, 7692, 7707, 8004, 8393, 8523]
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

## Implementation Plan

1. `Object.values = f`, `Math.abs = f`, `bind`, the missing global that is assigned and then updated, and the read past
   a left-out member become `agreesWithNode` rows in their files.
2. The row with the destructuring target takes today's text of the refusal.
3. The 29 rows go, with the import. Before that, check that `issue-8004-prepared-unbound-globals.test.ts` runs a
   program for each kind of writer they list (a second script that declares, assigns, or writes `globalThis`), and add
   the ones it lacks as programs compared with node.
4. No source changes. If a program turns out to answer otherwise than node, it gets an issue of its own.

Acceptance: the five files pass; no expectation is loosened to "refuses or runs".

## What was done

**The 29 rows stay.** #8004 did not remove their function, it renamed it: `absentProgramGlobal` is `unboundProgramGlobal`
now and gives a finer answer. Each row carries over: `true` is `"absent"` (12 rows), `false` is `undefined` (a source binds
or writes the name, 12 rows) or `"global-object"` (the read asks at run time, 5 rows). So no writer needs a cover in
`issue-8004-prepared-unbound-globals.test.ts`. New is a check against node: where the function says `"absent"`, node's read
throws the ReferenceError.

**Seven more outdated cases** came up while #8523 ran the neighbouring files:

| File | Test | On main | New expectation |
| --- | --- | --- | --- |
| `issue-7579-array-literals` | `refuses JSON` | runs, answers as node | node's answer |
| `issue-7574-object-value` | a static written through a value, then called | runs, answers as node | node's answer |
| `issue-7574-object-value` | a static written through a parameter, then called | runs, answers as node | node's answer |
| `issue-7574-object-value` | a static written on the global | runs, answers as node | node's answer |
| `issue-7574-object-value` | `Object.values({ a: 1 })` | compiles, aborts at the call | the abort at run time |
| `issue-7354-m-catch-and-tags` | D35, `formatIdentityFreeValue` | runs, answers as node | node's answer, for four kinds of value |
| `issue-7354-m-prototype-premise` | the prototype of the global object | an object | node's answer: an object with Object.prototype on its chain |

**`issue-8136-prepared-intl-namespace`, the order of the Intl rows:** the test asked that these rows come last in the catalog.
That rule is gone (coordination thread, 2026-12-22): a new row stands next to its family, and only the selectors up to the
second `%Object%` are fixed. The test now asks that Intl's selectors come after the two fixed ones.

**Seven more cases** failed in a run of the root tests on main 2160309141 (2026-12-22); three more of that run, in
`issue-7739-identity-only-named-abort`, were corrected by #8547. Checked on main aac49bcc57; every program
that runs was compared with node 22.23:

| File | Test | On main | New expectation |
| --- | --- | --- | --- |
| `issue-7839-prepared-dynamic-for-of` | for-of over a number | the TypeError, as node | node's answer, for a Boolean too |
| `issue-7839-prepared-dynamic-for-of` | an array with its own `@@iterator` | runs, answers as node | node's answer |
| `issue-7839-prepared-dynamic-for-of` | an overridden `Array.prototype[Symbol.iterator]` | runs, answers as node | node's answer |
| `issue-7839-prepared-dynamic-for-of` | a reach for %ArrayIteratorPrototype% | runs, answers as node | node's answer after its `next` is replaced |
| `issue-7933-prepared-keyed-collections` | `new Set("ab")` | runs, answers as node | node's answer |
| `issue-8004-prepared-unbound-globals` | a write of the global object under a computed key | creates the binding, as node | node's answer |
| `issue-8070-prepared-typed-array-methods` | `at` of a TypedArray | runs, answers as node | node's answer; the abort stays pinned with `toReversed`, which the realm lacks |

**One more case** in `issue-7354-o2b-to-primitive`: a program that names `Symbol` and converts an object was refused. It runs
on main 373a3c8478 and answers as node; the row compares with node now, with an object that holds `Symbol.toPrimitive` too.

`issue-7771-prepared-json-parse` ("calls a reviver on the holder in postorder") is unchanged: it passes on Node 22.23.5; a
reviewer saw it fail on Node 24.24, cause not looked for.

Which change made main right, found by building the compiler before and after it and running the case:

| Case | Pull request |
| --- | --- |
| the three written statics (they aborted or were refused), `Object.values({ a: 1 })` (it was refused) | 8014 (2026-12-12) |
| D35 | 8436 (#8363) |
| the prototype of the global object | 8247 (#8143) |

**Known gap, not agreement:** `id(Array).call(undefined, 3)`, a call through the value of Array, gives an array of length 3 in
node and still aborts here. The row only names the new place of the abort.

**The first table's other rows:** `Object.values = f`, `Math.abs = f`, `bind` and the updated global expect node's answer; the
row with the destructuring target takes the text of today's refusal. The row in `issue-7692` moved with #8523.
`refuses a spread element` did not name its refusal and does now.

**Still open, not changed here:** `Object.getPrototypeOf(globalThis) === null`, compared directly, ends in the run-time abort
(node: `false`). The same comparison answers where the value goes through a variable or a function.

**Seven of these rows left this change on 2026-12-23:** #8221 (PR 8307) corrects the three of
`issue-7350-slice1-expando-escape`, and #8631 (PR 8608) the four of `issue-7574-object-value`, each with the expectation given
above.

**One row of `issue-7574-object-value` is removed:** `Object.values({ a: 1 })`, called, as a static the realm lacks. On 2026-12-23 every static
that still aborts at the call has an open pull request (`values` and `entries` 8514, `assign` 8429, `fromEntries` and `groupBy`
8649, `getOwnPropertyDescriptors` 8617, `setPrototypeOf` 8296), so each of them would have to change the row. The row before it,
`typeof O["va" + "lues"]`, keeps an abort for a member of `Object` the realm does not answer; it aborts on the head of 8514 too.

**`issue-7574-own-property-names`** had one outdated row: the names of `Array.prototype` aborted, and main answers them since
#8547. The row compares the sorted names with node now, because the specification gives no order among a built-in's keys.

**`issue-7354-f0-dead-top-level-bindings`** had two outdated rows, found in a run of the neighbouring files on 2026-12-23 and red
on main 9cff7f21dd:

| Test | On main | New expectation |
| --- | --- | --- |
| the conversion of the Script global (`+globalThis`) | runs, NaN as in node; it aborted | node's answer |
| `let Infinity;` | throws while the module is instantiated, before the call the test watched | the throw, there or in the module's start |

## The changed files

- `tests/issue-7354-f0-dead-top-level-bindings.test.ts`
- `tests/issue-7354-m-catch-and-tags.test.ts`
- `tests/issue-7354-m-prototype-premise.test.ts`
- `tests/issue-7354-o2b-to-primitive.test.ts`
- `tests/issue-7574-object-value.test.ts`
- `tests/issue-7574-own-property-names.test.ts`
- `tests/issue-7579-array-literals.test.ts`
- `tests/issue-7839-prepared-dynamic-for-of.test.ts`
- `tests/issue-7933-prepared-keyed-collections.test.ts`
- `tests/issue-8004-prepared-unbound-globals.test.ts`
- `tests/issue-8070-prepared-typed-array-methods.test.ts`
- `tests/issue-8136-prepared-intl-namespace.test.ts`
- `tests/prepared-unresolvable-reads.test.ts`
- `tests/prepared-unresolvable-updates.test.ts`
