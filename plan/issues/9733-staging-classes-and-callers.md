---
id: 9733
title: "Prepared path: callers and arguments of functions, written class names, nested evals (staging)"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
related: [7489, 8958, 9217, 9218, 9341, 9348, 9378]
---

# Callers and arguments of functions, written class names, nested evals

## Problem

25 files of test262's `staging/` about classes and about `f.caller` / `f.arguments` fail on the Prepared path
(own run of the census on main 0a88fdf50a, 2026-12-26: 0 of 25 pass). Causes:

| Files | Cause |
| ----: | ----- |
| 13 | `f.caller` answers `undefined`, `f.arguments` stops the program; `arguments.callee` of a function whose name is written; `arguments[Symbol.iterator]` |
| 5 | a class declaration whose name the program writes has one home for its two bindings (§15.7.14) |
| 2 | an auto-accessor with a computed key, and a duplicate private name in an eval's text |
| 2 | `eval("eval('super()')")` and `new.target` there: the inner text was judged without the outer call |
| 3 | a proxy, or any built-in, as the parent of a class: not in this issue |

## Implementation Plan

Most of these are forms that other source says as well, so they join the rewrite that writes known eval texts into their
callers (`prepared-inlined-evals.ts`), as auto-accessors did (#9341). `withWrittenForms` runs two steps: the eval texts,
then, over their result, the forms, so that a form in an eval's text is served too. `written-over-source.ts` keeps
the chain of both, and `Function.prototype.toString` answers the first source.

- `src/ir/functions/caller-frame-text.ts` (new): in a program that is one script and reads `caller` or `arguments` of
  something that is spelled as a function (a function by name, a method, `arguments.callee`), each function starts with a `using` declaration that stands for its call.
  The reads look for the last call of the function. Every other program is unchanged.
- `src/ir/classes/class-declaration-text.ts` (new): `class C { … }` whose name is written, and read inside, becomes
  `let C = class C { … };`.
- `auto-accessor-text.ts`: serves a key that is the name of a variable whose one value is a string, a number or a symbol. It runs once, over the
  written eval texts, instead of beside them.
- `nested-eval-texts.ts`: a direct eval in an eval's text takes what it may name from the outer call, unless a function or a
  class of the text stands between.
- `frontend/eval/script.ts`: only a private name that the text does not declare depends on the caller.
- `arguments-object.ts`: `takesFunctionObject`, the mechanism of #9348, serves also a script's function whose
  binding is rewritten.
- `realm-code-text.ts`: another realm's `eval` may declare functions.

Quality: no second rewrite pass or marker mechanism; the forms are pure edits of a source and share `TextEdit`.

## Result

22 of the 25 files pass. A control of 843 other files (all that name `.caller`, `.arguments` or `callee`, and a sample of
eval, class and realm files) has no file that passes on main and fails here. The 805 programs of
`scripts/prepared-byte-identity.mts` are byte-identical.

## Limits

- A call by a built-in, and the call of a generator, an async or an arrow function, stand for nothing: the caller is the
  function around them.
- A function with default, rest or destructured parameters has no `arguments.callee`: it answers `null`, as a caller and
  for its own `arguments`.
- In a program that reads `f.caller`, each call holds one more object, so recursion ends sooner (own probe: at a depth
  between 3000 and 4000, on main above 8000). Any other program is unchanged.
- `X.arguments` of a class that has a `static caller` too stops the program, as before.
- Another realm's `eval` of a function whose name is there with other attributes than a plain property's stops.
- `f[k]` with a computed key keeps `undefined` for `caller` and the run-time abort for `arguments`; so does a program of
  modules, of more than one script or with a literal `Function` text.
- A class that is exported or has a decorator keeps one home for its name.
- Open: a proxy as a class heritage (`superCallBaseInvoked.js`, `superPropProxies.js`) and `super()` of a built-in that
  only the run time knows (`extendBuiltinConstructors.js`).
