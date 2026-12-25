---
id: 9532
title: "Prepared path: the test host's own eval hides the let of a further Script"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
related: [9193, 9221]
---

# The `eval` of the test host's `evalScript`

## Problem

`$262.evalScript("let a;"); a` ends the program on main. #9193 writes the `let` among the program's own declarations
unless other code may name `a`. Since #9221 a direct `eval` of an unknown text counts as such code, and the harness's
own `evalScript` has one, as its fallback. Each passed alone; together, on main 552b9ba5a3 (2026-12-25), these ES2015
files fail: `language/global-code/script-decl-lex-deletion.js` and `script-decl-lex-restricted-global.js`. The tests of
#9193 did not show it, because their `$262` had no fallback.

## Implementation Plan

- `prepared-inlined-evals.ts` finds the harness's object already; it now answers the declaration, so that
  `InlineEvalFacts` can say which call is the `eval` in it (`isHostsEval`).
- `further-script.ts` passes over that call: a text that is not written over ends the program before it. The names the
  object's other methods read still count (`structuredClone`).
- `inlined-text.ts`: a sloppy Script in a strict program runs through `Function`, as an indirect eval's text does since
  #9143. The special case that ended the program goes.
- `namedOnlyAfter` takes the nodes to pass over from its caller, as `findUse` does.
- `tests/issue-9193-further-scripts.test.ts` uses a `$262` of the harness's shape, and one the harness's own text.
- Quality criterion: one search for the harness's object, no second copy of `namedOnlyAfter`.

## Result

- Both files pass, and so do the other 32 of the same list.
- `script-decl-func-err-non-extensible.js` and `script-decl-var-err.js` pass, too, which only failed as strict code.
- Still failing: `script-decl-lex.js` (a store into a class declaration's name has no lowering),
  `script-decl-lex-var-declared-via-eval.js` and its Annex B sibling (an `eval` declared the name before the `let`).
- A review with fresh context found that passing over the whole object gave a wrong answer: with
  `$262.evalScript("let structuredClone = 1;")`, an earlier `$262.detachArrayBuffer(…)` threw. Hence the call alone.
