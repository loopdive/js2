---
id: 8716
title: "Six tests and four suites of the realm's source closures fail on main: their fixtures predate three changes"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: testing
goal: ir-full-coverage
sprint: current
related: [3518, 7354, 8492, 8505, 8573]
assignee: "ttraenkler/session-o"
---

# Fixtures of the realm's source closures

On main e947ba8356 these fail, and none of them shows a wrong answer of main:

| File | Fails | Cause |
| --- | --- | --- |
| `tests/issue-3518-native-realm-object-layouts.test.ts` | 5 tests, 4 suites in their setup | A captured numeric or dynamic parameter lives in a cell that the closure shares (issue 7354 L0c, issue 7554: `sharesCell`). `realmSourceFixture` gave the closure types no owner for the cell |
| the same 4 suites, behind that | | A closure becomes a function object where it is made (PR 7382). The resolver of the fixture knew neither that call nor the string of its name |
| `tests/issue-3518-native-realm-source-integration.test.ts` | 1 test | An object literal is the dynamic value from where it is made (PR 8518, found by bisection), so `run(): number` may not return `object.value` |

## Implementation Plan

Change the two helpers, no assertion:

- `tests/helpers/native-realm-object-layouts.ts`: reserve the cells as `program-consumer.ts` does; a control function takes
  the operands of the function-object call and does nothing. The suites test the state that the allocation gives a
  closure, which that call does not make. The sibling tests of `issue-3518-native-object-realm-declarations` were retired
  for the same cause; the compiled programs that replaced them do not cover the trap before the realm exists, the state
  of each closure and the identity of its realm. So these keep the hand-built resolver on purpose.
- `tests/helpers/native-realm-source-integration.ts`: `run` of `REALM_THROW_SOURCE` returns `Number(object.value)`.
  The test calls the getter itself, never `run`.

**Acceptance:** both files pass with their assertions unchanged; the other users of the helpers give the same results;
no source file changes.

## Result

Both files pass, 32 and 25 tests. The five other test files that use the helpers give the same results as on main.

## Not changed here

- `tests/issue-7380-prepared-production-setting.test.ts`, 7 tests: programs that ask for `target: "gc"`, an error since PR
  8211 (issue 8110). PR 8512 moves them to `standalone`.
- **A defect that this shows:** with the programs of PR 8512, row 790 throws on main: `Cannot read properties of undefined
  (reading 'flags')`. `analyzeMultiSource` calls `bindRequireResultsAsVariables(program.getSourceFile(name)!)`
  (`src/checker/index.ts`, since issue 8573) for every file, and TypeScript leaves a `.js` file out of the program without
  `allowJs`. Smallest case: `compileMulti` of the test262 Prepared entry, target `standalone`, a valid `.ts` entry and any unused `.js`
  file, without `allowJs`.
- `tests/issue-3518-native-realm-requirements.test.ts` passes on main e947ba8356 (it failed on c76c807739).
