---
id: 10031
title: "Call a built-in method held in a variable directly"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: function-call
goal: npm-library-support
sprint: current
---

# #10031 — Call a built-in method held in a variable directly

## Problem

npm packages keep built-ins in variables: `var hasOwn = Object.prototype.hasOwnProperty; hasOwn.call(object, key)`,
`var toString = {}.toString`, `var isArray = Array.isArray`. A method call `list.slice(1)` tests at the site, or in a
function the program shares, whether the callee is the built-in, and runs its algorithm. A call through a value does
not know which built-in to test: it goes to the dispatcher, which makes an argument vector and calls the realm's
built-in caller, one function that compares the callee with every built-in that the program holds as a value.

## Implementation Plan

- `src/ir/analysis/borrowed-methods.ts` (new, syntax only): the method name a variable takes in its file. It is a
  guess about the callee, never a proof. `borrowed-array-methods.ts` (#9345) asked the same of a program's Array
  methods, so it now uses the new module's two questions (`methodTaken`, `methodRead`).
- The front end puts the name on the call as a hint, through the existing field for source methods
  (`prototypeMethod`, `builtinCandidate`).
- The legalization (`dynamic-prototype-methods.ts`) calls a shared function for it, `__borrowed:<arguments>:<name>`:
  the family of `__call:…` (#9600) with one more access, and the same body (`methodCallByName`), but for a `this` that
  may be any value. That body tests the callee's identity and leaves any other callee to the dispatcher.
  `Function.prototype.call` keeps its own test at the site.
- Without a built-in of that name among the program's values, nothing changes.

Acceptance: same results as Node for each kind of receiver, for wrong guesses, and for a replaced `call`; no new copy
of an algorithm's lowering; the sample calls of the npm corpus get faster on average and none slower.

## Result

Per operation in ns, one program, Node 25.9.0, main cbabf79eb without and with the change (2026-12-27):

| | Node | before | after |
| --- | ---: | ---: | ---: |
| `isArray(list)` | 1 | 33 | 12 |
| `floor(x)` | 2 | 21 | 2 |
| `keys(object)` | 9 | 118 | 92 |
| `has.call(object, "b")` | 5 | 70 | 51 |
| `slice.call(list, 1)` | 19 | 179 | 123 |
| `Reflect.apply` of a function, whose list throws | 550 | 414 | 310 |

Sample calls of the npm corpus, 65 packages: 18 change. is-callable 1.6, 1.8 and 9.8 times as fast, extend 1.21, dequal
1.11, define-properties 1.10, decimal.js up to 1.08; two of three fast-deep-equal calls 1.05 times as slow, though their
code does not call a borrowed method (its functions are inlined another way). The binaries grow by 0.35 % together, at
most 4.1 % (extend): each argument count of a borrowed method has a copy of its algorithm.

The review's points: the guess first existed twice (now shared with #9345), `Function.prototype.toString` was not among
the tested functions, and comments named only the realm's caller. A built-in that a program takes with a test
(`Array.isArray || own`, `test && Reflect.apply`) counts since the measurement of is-callable.

Not covered: `String.fromCharCode` in a variable, and an optional call (`has?.call(…)`). Both take the way they took.
