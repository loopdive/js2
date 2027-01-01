---
id: 10898
title: "Texts of eval and Function see the variables of a strict script, and CI runs their strict pass"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: eval
goal: ir-full-coverage
related: [10218, 9222, 9733, 6463]
assignee: "ttraenkler/claude-test262-page"
origin: "Project lead, 2027-01-01 06:03Z: bring js2 to 100 % on the comparison page, fix the 8 gaps and the CI that does not see them"
layer-budget-allow-middle:
  count: 45
  reason: "2027-01-01: a Function text of a strict script had no callers, and a run-time text no variables of the script: new behaviour, whose code is shared with that for eval texts and direct evals"
layer-budget-allow-built-ins:
  count: 30
  reason: "2027-01-01: one more operation between a program and the engine for run-time texts"
---

# #10898: Texts beside a strict script

The comparison page runs every test262 file without flags in sloppy and in strict code. In the full run of 2026-12-31 (js2
7759aeb308) 151 files failed. 139 of them lack a part of the host, two need a host whose main thread may not wait, two
were a stack overflow in the compiler that is gone on main. Eight are js2's own, all in the strict pass:

| Files (`staging/sm/`) | What failed |
| --- | --- |
| `class/methodOverwrites`, `regress/regress-584355` | `new Function("x = 1")` in a strict script stored nothing, and `caller` of a function in such a text was `undefined` |
| `strict/{15.3.5.1,15.3.5.2,15.5.5.1,8.12.5,8.12.7,8.7.2}` | a text that only run time knows did not find a `var`, `let`, `const` or function of the program's script: a trap or a `ReferenceError` |

The second cause is none of test262 alone: `let k = 1; (0, eval)(input)` threw for an input `k`.

CI counted all eight as passes. Its runner leaves out the strict pass of a test that shows nothing that differs there
(#6463), and did not count a text as such.

## Implementation Plan

**Target structure**, no new module:

| Where | What |
| --- | --- |
| `src/ir/eval/script-stores.ts` | `storedByScript` takes the parameters of the function whose body it writes, so that the texts of `eval` (#9222) and `Function` share it |
| `src/ir/eval/nested-eval-texts.ts` | `textsWithOwnEvals` gets the callers of the text's functions and a further step for the body |
| `src/ir/functions/caller-frame-text.ts` | `withCallerFrames`: the edits of #9733 for a text that is a script of its own; they ask for the declaration of a name alone, no longer for a type oracle |
| `src/ir/eval/run-time-text.ts` | `scriptScope`: the accessors that a direct `eval` gets, for the `let`s, `const`s and classes of the script; both share `variablesOf`. Its `var`s and functions become properties of the global object, as in any script that hands that out |
| `src/stdlib/run-time-code/` | the operation `SCRIPT_SCOPE`: the program gives those accessors once, the global object of the engine looks there before it asks the program |
| `tests/test262-original-harness.ts` | a call of `Function` and the two helpers of `sm/` that run the texts of a test keep the strict pass |

**Acceptance criteria**

- The eight files pass in both passes with the page's own runner.
- A program without a run-time text, and a module, get no accessors.
- No second copy of the accessors, the store edits or the frame edits.

## Review

A review by a fresh agent found four regressions of the first version, which gave the accessors for all names: globals
named `value` or `place` were hidden by the accessors' own parameters (an old error of direct evals), attributes of a
`var` set by a text were lost, a text's `var` of the name of a script's `let` overwrote that, and a caller read in a
parameter's default before an empty body broke the text. All are fixed and have rows in the test.

Its checks also led to an older wrong value: after a text with `var x` of a script's `x`, later texts read the value that
`x` had then. QuickJS got a copy of a property that cannot be deleted.

A second look at the fixed version confirmed that and left remarks on comments, names, limits and a parameter that
nothing read, which are followed.

## Result

- With the page's runner and its host for js2, the eight files, nine further ones with the strict helper and the two Intl files pass.
- 240 files get a strict pass in CI again. The page has always run those.
- Tests: `tests/issue-10898-texts-beside-a-script.test.ts`, and the rule of the strict pass in
  `tests/issue-6463-strict-rerun-elision.test.ts`.

**Limits**

- Run-time texts: four, in `docs/run-time-code.md`. The engine asks one object for global names and for members of
  `globalThis`, and finds its own built-ins before that.
- A `Function` text of a strict script that the compiler knows stores by `=` and `+=` into `var`s. `x++`, a store into a
  `let`, a pattern, a loop head and a store in a parameter's default are refused as before.
- `caller` in a `Function` text of a strict script knows the calls in that text alone, and is `undefined` where the text
  stores into nothing outside.
