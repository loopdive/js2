---
id: 8299
title: "A var that redeclares a simple catch parameter assigns the parameter on the Prepared path (B.3.5)"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8282, 8245, 7377, 7106]
# 2026-12-21: +2 lines in from-ast.ts: the import of the shared predicate and the guard in
# bindUninitializedModuleVar, the one place a script var declaration brings its global into scope.
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/claude-es5"
---

# A var that redeclares a simple catch parameter

B.3.5 (B.3.4 in later editions) lets the block of `catch (e)` declare
`var e`. The binding belongs to the function or the script, but inside the
catch block the name is the parameter's, so the initializer (or a `for`,
`for-in` or `for-of` head) assigns the parameter:

```js
foo = "prior";
try { throw 1; } catch (foo) { var foo = "init"; }
foo; // "prior"
```

On the Prepared path a script refused the whole module-init
(`module-init unit contains a nested var declaration`), because the script
var model excluded such a list (`isModuleInitVarList`). Function code demoted
the function (`redeclaration of 'foo'`), which aborts at run time.

## Implementation Plan

Measured on main 702ed062d0 (2026-12-21), local standalone IR runs
(`TEST262_COMPILER_PATH=ir`, chunk-dynamic runner, quickjs eval engine):

- `annexB/language/statements/try/catch-redeclared-*` (5 files): 0/5 pass,
  all five refuse with the nested-var message. Three are ES5 (`var-statement`,
  `var-statement-captured`, `for-of-var`), two ES2015 (`for-in-var`,
  `for-var`).
- Cluster C-catch-blockfn (8 `annexB/language/function-code/*-func-no-skip-try.js`)
  is the Annex B block function under `catch (f)`; PR #8357 (#8282) fixes it
  and is in the merge queue. Not duplicated here.

Structure:

- `src/shared/var-declaration-lists.ts` owns the rule. A new
  `namesSimpleCatchParameter(name)` says whether a `var` name sits in the
  block of a same-function catch whose simple parameter has that name. The
  Prepared model (`"with-for-in-of-heads"`) of `isModuleInitVarList` keeps such
  a list as script vars when its writes resolve to the parameter
  (`resolvesToParameter`: identifier declarators, or a for-of head). The
  ordinary model is unchanged, so legacy and the ordinary pipeline still
  refuse it.
- `src/ir/functions/function-hoisting.ts`: `matchingVarBinding`, the binding
  a `var` declarator writes where it stands, also answers the catch parameter.
  `lowerVariableDeclaration` and `for (;;)` heads already route through it.
  Script code matched only because neither side had a body (`undefined ===
  undefined`); now the rule is explicit and covers function code too.
- `src/ir/from-ast.ts`: `bindUninitializedModuleVar` does not bring the
  script var's global into scope under such a catch, so a `for (var e in o)`
  head writes the parameter.

Reuse: `catchParameterIsRedeclared` (existing), `matchingVarBinding`
(existing write path), `identifierWriteTarget` and `assignmentTargetReference`
(for-in and for-of heads already resolve through the scope). No new lowering
arm.

Refused, not miscompiled: a pattern declarator that redeclares the parameter
outside a for-of head (its leaf writer, `moduleLeafBinder`, writes the global),
a pattern parameter (an early error), and a `with` body inside the catch
(storage refusal already in place).

Acceptance:

- The five `catch-redeclared-*` files pass, verified IR; no pass→not-pass in
  `annexB/language/{function-code,global-code,eval-code,statements/try}` and
  `language/statements/try` (987 files).
- Code quality: one shared predicate next to `catchParameterIsRedeclared`; no
  new lowering arm or per-site copy; ordinary-model and gc output unchanged.
- A focused test compares script and function cases against Node, with
  inverted assertions as negative controls.

## Results

Local standalone IR runs on main 702ed062d0, 2026-12-21
(`TEST262_COMPILER_PATH=ir`, chunk-dynamic runner, quickjs eval engine). The
corpus copy the runs read has `harness/` and every measured directory
identical to Test262 b363f29d3c (`diff -rq`).

| Selection | main | this change |
| --- | --- | --- |
| `annexB/language/statements/try/catch-redeclared-*` (5) | 0/5 | 5/5, all verified IR |
| Task targets: 3 catch-redeclared + 8 C-catch-blockfn (11) | 0/11 | 3/11 |
| The same 11 with PR #8357 merged | 8/11 | 11/11 |
| Neighbours: the 5 directories below (987) | 822/987 | 827/987 |

Neighbours by directory, main → this change: `annexB/language/eval-code`
367 → 367/469, `annexB/language/function-code` 148 → 148/159,
`annexB/language/global-code` 136 → 136/153,
`annexB/language/statements/try` 0 → 5/5, `language/statements/try`
171 → 171/201. No pass → not-pass and no other status change.

JS-host output: the gc binaries of 246 sources are byte-identical between
702ed062d0 and this change (241 Test262 files from `language/statements/try`,
`annexB/language/statements`, the `*-no-skip-try` files and two staging catch
files, plus five catch redeclaration programs; sha256 of each binary).

After merging main 9b847c5af6 (#8327): the five `catch-redeclared-*` files
still pass, verified IR; the eight C-catch-blockfn files wait for #8357.

Edition: `catch-redeclared-var-statement`, `-var-statement-captured` and
`-for-of-var` are ES5; `-for-in-var` and `-for-var` are ES2015.

Tests: `tests/issue-8299-catch-var-redeclaration.test.ts` (13 cases: script
and function code against Node, two inverted assertions, the pattern
refusal). Two root test files this change touches already failed on
702ed062d0 because their expectations were stale; each stale row now asserts
the program's Node answer instead:

- `tests/issue-7354-o5-for-in.test.ts`: the script-var model rows (a `with`
  body's lists, which the Prepared model admits since #8135, and now the catch
  rows), and the `let` identifier head, which compiles and agrees with Node.
- `tests/issue-7372-nested-script-var.test.ts`: the catch redeclaration row
  (this change) and the two nested pattern rows, which compile and agree with
  Node since b9a77712ec.

Still failing on main and untouched here: one case in
`tests/issue-7354-l0c-annex-b.test.ts` and eleven in
`tests/issue-4206-prepared-with-var.test.ts` (identical lists on 702ed062d0).

Not covered: a closure that captures the catch parameter (a run-time abort
before and after: `captures non-local binding`), a pattern declarator outside
a for-of head, a pattern parameter (an early error) and a `with` body in a
script catch (refused by name).
