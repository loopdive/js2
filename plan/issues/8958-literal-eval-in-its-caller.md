---
id: 8958
title: "Prepared path: a literal eval runs in the scopes of its caller"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8894, 8907]
related: [7363, 8239, 8949, 8213]
loc-budget-allow:
  # 2026-12-24: which declaration may take an outer name; the analysis is in entry-lexicals.ts.
  - src/ir/from-ast.ts
---

# A literal `eval` runs in the scopes of its caller

An `eval("…")` whose text is known when the program compiles joined the program as an extra script, called at the site. A
script sees no local variables, so each use of the caller's scope needed a kind of its own (`activation-eval`,
`lexical-eval`, `lexical-block-eval`), each with a long list of conditions. Most texts met none.

## Measured

- Base: the daily run of all of test262 on the IR path, main `cbb0964c`, 2026-12-24. 695 files whose eval text is known
  fail; 954 files with an eval pass.
- PerformEval runs a text in the scopes around the call. An arrow function written at the call has the same scopes,
  `this`, `super`, `arguments` and `new.target`. What it does not give is the caller's variable environment, where a
  sloppy text declares its `var`s and functions.

## Implementation Plan

Write the text into its caller before the analysis, and drop the kinds this replaces.

- **The site** (`src/ir/eval/literal-eval-site.ts`, new): which call is an eval with a known text, direct or indirect.
- **The rewrite** (`inline-eval-text.ts`, new). Expressions become `(0, a, b)`; statements become
  `(() => { …; return completion; })()`. An indirect text runs in the global scope, so it is taken only where its names
  mean the same at the call.
- **The value of a statement list** (`eval-completion.ts`, new): §8.3's UpdateEmpty as stores into one variable, and
  nothing where the caller discards the value.
- **Where a declared name lives** (`eval-name-places.ts`, new): the caller's own binding, a fresh `var` of the caller, a
  property of the global object, or nowhere outside the text. A name that fits none keeps the old way.
- **The edits of the declarations** (`eval-declaration-edits.ts`, new): stores in place of `var`s, hoisted and Annex B
  block functions, creating global properties that can be deleted.
- **Errors of a text beside its caller** (`caller-lexical-collision.ts`, replaces `caller-scope-errors.ts`): a `var` that
  meets a `let` on its way out.
- **What the program may see of the rewrite** (`src/shared/written-over-source.ts`, new): `toString` of a function still
  answers the text the program had. The record of edits maps a node back to it.
- **Shadowing.** A text's `let x` beside the caller's `x` needs a block binding with the name of an outer one, which the
  Prepared path refused. `entry-lexicals.ts` already gives such bindings cells; `from-ast.ts` now asks it, and
  `function-local-var.ts` keeps a body `var` apart from the `let` of a block.
- **Removed**: the kinds `activation-eval`, `lexical-eval` and `lexical-block-eval`, about 1,000 lines.
- **Code quality.** One concern per new file; no new arm in `lowerCall`; the old kinds go in the same PR.

Acceptance: each program of `tests/issue-8958-literal-eval-in-caller.test.ts` prints what Node prints; the behaviour rows
of the tests of the removed kinds still pass; no file that passes on the base stops passing; the programs of
`scripts/prepared-byte-identity.mts` keep their bytes.

## Result

2,254 files: those with an eval text (failing and passing) and those about scopes and shadowing. On main `94ce923c9` plus
#8894 and this change, 2026-12-24: 1,752 pass, 540 of them failed on the base, and none that passed on the base fails.
The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

## Review

A review with fresh context (2026-12-24) ran about 250 programs against Node and found 13 kinds with a wrong result, among
them: a `var` of a text in a loop lost its value between passes; a text saw the `var` of a later one; a declaration in
place of which an expression ran on into the next line; `toString` showed the rewritten source. Each now agrees with
Node or aborts as before, and has a test. Kept on purpose:

- One text that fails the gates of a compile still cancels every rewrite of its program: the texts share one analysis.
  The case the review found (a `finally` block without a last semicolon) no longer fails them.
- Names that a block hides: since #8952 landed this uses its `hideShadowed`, which now also takes a `switch` and forgets
  what is known of writes to the hidden names.
- V8 answers 1 for `eval("try { try { 1 } finally { 2; throw 3 } } catch (e) { }")`; §14.15.3 says undefined, as here.

The merge queue found one more (`tests/issue-7487-prepared-literal-function.test.ts`): a program that replaces `eval`
through the global object that `Function("return this")()` answers still ran the built-in. The rewrite now reads the
literal `Function` texts too when it asks who holds the global object.

## Left out

- `eval` guarded at run time where the program may replace it, and `eval` as a value: after #8213.
- A text in a parameter list (about 20 files), which has a variable environment of its own.
- `var`s of a text on a global object that the program locks or that inherits the name: the old way refuses or takes them.
- Shadowing in `for-in` and `for-of` heads, by class declarations and of `arguments`.
- What a text in a class must reject: #8949.
