---
id: 9759
title: "Prepared path: functions and unscopable names in `with`, labelled functions, a block's generators, closures in a `for` head"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: with, annex-b
goal: spec-completeness
sprint: current
related: [8589, 8135, 7372, 8477, 9180, 9738]
---

# #9759 — `with` and old block functions

## Problem

11 files of `staging/sm` about `with` statements and Annex B functions fail on main 830afd8b6 (2026-12-26):

| Program | Before |
| --- | --- |
| `with (o) { function g() { return f(); } }`, also a generator, an async function, `x = class {}` | refused |
| `with ([1]) { values }`: a name `Array.prototype[Symbol.unscopables]` lists | refused |
| `with (o) { String(5) }` | run-time abort |
| `function f() { { function* g() {} } return typeof g; }` | abort |
| `{ l: function f() {} }`, also in the text of an `eval` | refused |
| `eval('eval("var v")')` | abort |
| `for (let f = () => f; ; )` | abort |

## Implementation Plan

- **`with`** (`object-environment.ts`): a record's lookup has asked `@@unscopables` since #8589, and every function a
  body creates rebuilds the records from its captures, so both refusals go. What stays refused is a class that reads a
  name. The built-in constructors a body calls are read off the global object: held as values.
- **Generators and async functions of a block** (`annexb-block-functions.ts`): lexical only, as in strict
  code. The old compiler asks the same predicate, so its answer changes too.
- **Labels** (`shared/function-labels.ts`): the mask of #9180 takes every list, not only the script's own, and the texts
  of evals. The functions around keep their text (`unmaskedText`).
- **An `eval` whose text is one `eval`** (`nested-eval-texts.ts`): the inner text runs in its place.
- **`for` heads** (`entry-lexicals.ts`): a head is a list whose names its own initializers may use, as a block's are.

**Left out.** `block-scoped-functions-annex-b-arguments.js` and `regress/regress-602621.js` want `arguments` to be the function after
`{ function arguments() {} }`; `annexB/language/function-code/block-decl-func-skip-arguments.js`, which passes, wants the
arguments object. No engine passes both. Node answers the function; the test that passes today belongs to a gated edition.
A labelled function inside a function that an `eval` text declares still stops the program, as on main.

**Acceptance criteria.** Correctness: every program above agrees with node, the other 9 files pass, no other file is lost.
Code quality: no new mechanism where one exists; the list of names a `with` refused and a second `isInWithBody` are gone.

## Result

9 of the 11 files pass, checked with the queue's runner on the IR path (2026-12-26); the two left are the contradiction
above. Four more, `lexical-environment/unscopables-{basics,const,miss,tdz}.js`, pass again: since #9433 a literal inside
the object of a `with` could be a struct, which no lookup by a name can read (`general-uses.ts`). The other language tests that hold `with`, `eval`, a label or a block function lose nothing against main.

A review with fresh context found an `eval` text with a syntax error that ran instead of throwing. Fixed; the test file
holds it.
