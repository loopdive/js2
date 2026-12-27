---
id: 9864
title: "Name the few unknowns behind slow code and unused code, and waits that could run together"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: tooling
goal: performance
sprint: current
related: [9184, 9355, 9476, 9577, 8839]
---

# #9864 — Where the unknowns of a program sit

## Problem

`js2wasm explain` (#9476) lists slow places one by one, each with the operand whose type is not proven. One unknown value
can be behind hundreds of them, and the list does not say which. Nor does anything tell the author why unused functions
stay in the module, or that several `await`s in a row do not need each other.

## Implementation Plan

Extends the performance report instead of adding a tool. `performanceReport: "unknowns"`, which `explain` sets, adds the
section `unknowns`; other compiles do no extra work.

| Module | Concern |
| --- | --- |
| `src/ir/analysis/object-flow/unknown-sources.ts` | goes from an expression without a known type back to where its value comes from |
| `src/compiler/program-unknowns.ts` | joins the slow operations of the final IR with those origins; the words and the fixes |
| `src/compiler/independent-awaits.ts` | waits in a row of which none uses the name of an earlier one |
| `src/ir/text/unknowns.ts` | the form of the section and its text |

Reused, not copied: `keptByUnknowns` asks the analysis that removes unused declarations (#9577) twice, once as if the
unknown places used nothing. `prototypeRoutes` gives the places for which `prototypesArePristine` is false, and the latter
is now "there are none". `wholeProgram` and `reportedTypes` share the start of the object flow with the layouts (#9782).

Quality criterion: no second rule for what counts as unknown. Each analysis answers with places, and its old yes or no is
derived from them.

## Result

Measured on 2026-12-26: Acorn at 276125764, the rest at 611d14cef.

- Acorn: 77 % of the estimated cost of its slow places comes from values that code outside the program passes or stores
  (7590 places), 8 % from functions whose callers are not seen, 0.9 % from 52 places that could change the methods of
  texts.
- The advice was run. Best of 20 runs on one machine, once each:

  | Program | before | after |
  | --- | --- | --- |
  | object of the caller read in a loop, copied with `Number(…)` | 77.7 ms | 2.1 ms |
  | list of the caller, copied | 3.1 ms | 1.0 ms |
  | `JSON.parse` items summed 100 times, copied (best of 15) | 11.3 ms | 3.7 ms |
  | one number of the caller, `Number(n)` | 5.3 ms | 5.3 ms |
  | text of the caller, `String(text)` | no difference beyond the spread between runs | |

  So no fix is given for a parameter whose methods the program calls as those of a text.
- The modules of the 810 programs of `scripts/prepared-byte-identity.mts` are the same as on main. Acorn compiles in the
  same time (36.0 and 36.2 s in the second of two runs). With `"unknowns"` it takes about 3 s more.

An independent review ran the report on 30 small programs. The answers of the changed analyses were the same as before on
2500 files. It found nine wrong or missing statements in the report (a `Promise.all` line that changed the program, a
wait called independent although a local function used the earlier value, arrow functions not counted, compiler-made
names shown, and others). They are fixed or, for functions that a spelled name of `import()` uses, reworded.

## Limits

- The share is an upper bound: with the type known, a place can stay slow. Loops over the parts of a text are such a case.
- The value bridge stores what the caller passes into objects by keys that are not spelled (`o[k] = v` in
  `value-bridge-helpers.ts`). The flow takes such a store for one that can reach every object of the language, so after
  `const own = String(text)` the result of `own.split(…)` still counts as unknown. Telling the flow that the bridge only
  fills objects of its own takes this away; it changes no module that was tried. A follow-up.
- Lodash is too large for the flow: the report says that it can not trace the types.
- Waits: names only, with those in the functions of the same file that a call may reach. Whether a call relies on what another one did needs the effects of calls.
- Not asked: functions that stay because a file is a script, waits in loops, what changes the prototype of arrays.
