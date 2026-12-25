---
id: 9394
title: "The npm suites get the embedder's timers and page; `Object.keys` and copies of the global object work"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
feasibility: medium
task_type: bug
area: tooling, ir, runtime
language_feature: reflection
goal: npm-library-support
sprint: current
related: [7013, 9011, 9168, 9257, 9346, 9350, 9351]
---

# The npm suites get the embedder's timers and page

## Problem

Since the timers (#9257) and the page's globals (#9168) are on main, almost every npm package scores 0 in its own suite.
Workflow run 51837736392 of 2026-12-25 19:38Z (main at `954f8c6c3`): clsx 0 of 32, cookie 0 of 63,740, three 0 of 18, 22
of 24 packages in all. The page would show that with its next update. Two causes, both in the test setup:

1. `upstream-standalone-lane.mjs` gave a module the clock alone and refused every other import. The assertion shim names
   `setTimeout`, `performance` and the page, so each module now imports `__monotonic_now`, `__wake_after` and
   `__page_exchange`.
2. clsx's generated files hold TypeScript, but were named `.mjs`. The old compiler path did not mind (#9346).

Nothing in the merge queue ran a suite, so nobody saw it.

One cause in the compiler: `Object.keys`, `Reflect.ownKeys`, `Object.assign` and `{ ...globalThis }` aborted at the global
object. lit does that when its element classes load. Only `Object.getOwnPropertyNames` knew the table of the global
object's names (#9011).

## Implementation Plan

| Where | Change |
|---|---|
| `tests/dogfood/upstream-standalone-host.mjs` | new: the services an embedder provides, named by the compiler's own contracts, and the wait for a module's next timer |
| `tests/dogfood/upstream-standalone-lane.mjs` | uses it, on every way a module starts: linked, in-process, in a worker |
| `upstream-suite-compile-worker.mjs`, `upstream-suite-runner.mjs` | **removed**: the `source` mode without a caller, the pin to the old path |
| `clsx-upstream-suite.mjs`, `react-upstream-suite.mjs` | clsx's files are `.ts`; react's suite drops the pin to the old path |
| `.prettierignore` | the generated `*.performance.json`, which the commit hook reformatted |
| `own-key-walk-bodies.ts`, `realm-array-bodies.ts` | `eachGlobalObjectKey` serves each list of string keys through `eachOwnKey`, instead of its own loop for names |
| `manifest.ts`, `native-realm-arrays.ts` | which operations list string keys is said once (`STRING_KEY_LISTS`), also for another realm's global object (#8781) |
| `builtin-method-algorithms.ts`, `dynamic-copy-properties.ts` | copying asks whether a key is an enumerable own one, and no longer builds a descriptor object per key |

Acceptance: the suites below pass again; a test in the merge queue fails when a program imports a service the suites do
not have; the lists of the global object's string keys equal Node's.

## Result

Measured 2026-12-25 with Node 24 on this branch (main `552b9ba5a` merged):

| Package | Main | This branch |
|---|---|---|
| clsx | 0 / 32 | 32 / 32 |
| cookie | 0 / 63,740 | 63,734 / 63,740 |
| three | 0 / 18 | 18 / 18 |
| redux | 0 / 82 | 79 / 82 |

What still fails there: `Buffer` (cookie, 4), two date rows of cookie, Node's `vm` (redux, 1, a matter of the test and not
of the package), and `globalThis.console = undefined` (redux, 2).

`tests/issue-9394-npm-suite-host.test.ts` runs a small suite with clock, timers and page in the merge queue. It fails on
main with the three import names.

Copying an object of 20 keys 20,000 times takes 43 ms instead of 80 (`Object.assign`), 34 instead of 76 (spread) and 40
instead of 83 (`Object.entries`); `Object.keys` stays at 10. Best of 7 in Node 24, three runs of each tree in turn.

A promise of a test that was given up no longer counts for the test that runs when it settles, and a timer that throws
does not keep the others from running.

Limits, unchanged: a program aborts at `Object.getOwnPropertySymbols(globalThis)`, `Object.getOwnPropertyDescriptors(globalThis)`,
a proxy of `globalThis` whose keys it lists, and a list of the keys after `globalThis[5] = 1`.
In a script, a built-in made enumerable is listed after the declared names, where Node lists it before them.

Not here: lit and react-dom, whose own runners still name the old path.
