---
id: 9071
title: "Prepared path: a literal eval checks the global eval where it runs"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8958, 8213]
related: [8907]
---

# A literal `eval` checks the global `eval` where it runs

## Problem

#8958 writes the text of `eval("…")` into its caller. It writes none of a program in which code may replace the global
`eval`: a store to the global object under a key the source does not spell (`global[name] = value`) is enough. The
harness of test262 has such a store in several helper files, and Annex B tests reach the global object by
`Function("return this;")()`.

Measured on main `cbb0964c` plus #8958, 2026-12-24: 312 of the 8,987 ES5 files fail on the Prepared path, about 66 of
them for this reason alone.

## Implementation Plan

- **The call asks.** Since #8213 the global `eval` is a live property of the global object. The rewritten call reads it
  once and runs the text where it is the realm's function, and otherwise calls what it finds with the call's own
  arguments (§13.3.6.1). `src/ir/eval/guarded-eval-call.ts` writes both; the realm's function is a constant taken before
  the program's first statement, so only a program of one script gets this.
- **Only where needed.** The program is first written plain, as before; the guarded form replaces it where the result may
  replace `eval`.
- **Names the rewrite makes** share one prefix (`written-names.ts`). Until now any `__js2wasm_` in a file kept its evals
  from being written, and the harness's prelude has such names.
- **Global names of other environments.** `global`, `self` and `window` are ordinary global names in standalone:
  `excludedGlobalKey` asks `realmGlobalMayHold`, as the eval's own check does. That list is gone.

Quality: one module per concern; the analysis and writing steps of `withInlinedEvals` run in one shared function.

## Result

Measured 2026-12-24 on the Prepared path against CI's run on main `cbb0964c`, together with #8958, #8995 and #9035:

- Of the 222 ES5 files that still failed with those, 66 more pass; 156 of 8,987 are left.
- Control: of the 3,086 files that name `eval` or `Function` code, 3,076 ran (the harness leaves out ten of
  `staging/sm`). 775 newly pass with the four pieces together, none is lost.

- Older tests that expected a refusal where a script replaces `eval` through the global object now run and agree with Node.

## Review

A review with fresh context compared programs with Node. Corrected since: a replaced `eval` whose text declares a `var`
aborts at the call, because the caller would keep the variable; `yield` and `for await` at the top of a text are refused,
since the caller gives them another meaning; a script that starts with an eval call captures the original `eval` before it.
`withInlinedEvals` is split by concern, and the test for a string statement is shared with the directive prologue.

A `Function` text that only gives out the global object does not make the calls ask, so `Function` stays the realm's there.

## Left out

- `eval` called as a value (`var e = eval; e("…")`), with several arguments, or with a text that is no constant.
- Several scripts or modules: nothing runs before the first statement of all of them.
