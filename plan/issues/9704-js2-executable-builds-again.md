---
id: 9704
title: "The js2 executable builds again and has Intl compiled in"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: tooling
goal: test262-conformance
sprint: current
related: [9065, 9316, 9333, 9338, 9390]
---

# The js2 executable builds again and has Intl compiled in

## Problem

`node scripts/build-js2-executable.mjs` fails on main f626c0e4bc (2026-12-26), and with it the full test262 run of
loopdive/test262-data (run 51860334193): `no library: … arg 1 of call to append is string, expected f64 in splitList`.

The executable compiles the library of Temporal alone. In it nobody calls `splitList`, which passes `append` a text; every
call that runs passes a number. The object flow gives an argument no type where the call never runs, so `provenTypes`
declared the parameter a number. An ordinary program loses such a function before it is lowered; a library keeps it. CI did
not show it, since #9390 its library has Intl too, which calls `splitList`.

The executable also compiles Intl from its text for every program that names it, where CI has it compiled.

## Implementation Plan

- `src/ir/functions/calls-that-never-run.ts`: a parameter keeps its type only if the arguments of the calls that never run
  fit it: a value of that type, or a dynamic one, which the call converts. An argument that may get another type from the
  same proof (`same(2)`) does not fit. Other programs keep their types: `if (DEBUG) gcd(o.d.a, o.d.b)` costs nothing.
- `scripts/build-js2-executable.mjs`: the library is CI's, Temporal and Intl in one (`wholeRealmLibraries`). The plugin that
  inlines the libraries takes them as an argument.
- `src/compiler/realm-library-supply.ts`: a compiled supply names the libraries it was compiled from (`sources`) instead of
  one text. A program names the whole where it names one of them. One that needs another library beside it, as the one that
  prints objects, gets those that it names, and of Intl only the members that it reaches, as before.

Acceptance: the executable builds, a program that names Intl compiles faster, one that names Temporal no slower. No second
list of the globals of the whole library.

## Result

The executable builds. Seconds to compile one program, before (the first fix alone) and after, 4-core cloud container, Node
25.9, 2026-12-26, single runs:

| Program | Before | After |
| --- | --- | --- |
| `Intl.NumberFormat`, `Intl.DateTimeFormat`, texts printed | 34.7 | 4.4 |
| the same with an object printed | 19.1 | 17.6 |
| the same in `setTimeout` | 16.5 | 17.3 |
| `Intl` in the text of a composed `Function` | 43.5 | 39.4 |
| `Temporal.PlainDate`, a value printed | 21.6 | 20.3 |
| neither | 0.4 | 0.4 |

Building the executable takes 4.3 minutes instead of 1.5, once per build.

Tests: `tests/issue-9065-proven-types.test.ts` ("a call that never runs"), `tests/issue-9338-library-beside-another.test.ts`.
