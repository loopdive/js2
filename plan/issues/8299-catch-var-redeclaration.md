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

Structure (revised after the review, see "Review"):

- `src/shared/var-declaration-lists.ts` owns the rule.
  `simpleCatchParameter(clause)` names the parameter a `var` may redeclare
  (B.3.5 exempts only a simple one). Selection asks
  `catchRedeclarationWritesParameter(clause, list)`: the Prepared model
  (`"with-for-in-of-heads"`) of `isModuleInitVarList` keeps a catch-redeclared
  list as script vars when every write of the name reaches the parameter,
  that is a for-of head, or each declarator that names the parameter is an
  identifier. Lowering asks `namesSimpleCatchParameter(name)`: whether a
  `var` name sits in the block of a same-function catch whose simple
  parameter has that name. Both use `simpleCatchParameter`. The ordinary
  model is unchanged, so legacy and the ordinary pipeline still refuse it.
- `src/ir/functions/function-hoisting.ts`: `matchingVarBinding`, the binding
  a `var` declarator writes where it stands, also answers the catch
  parameter, except for `arguments`: in function code that `var` binding
  holds the arguments object, which entry hoisting does not model, so the
  declaration keeps its demotion. Script code matched before only because
  neither side had a body (`undefined === undefined`).
- `src/ir/from-ast.ts` (one changed line): `forInHead` asks
  `matchingVarBinding` before `bindUninitializedModuleVar`, the order
  `lowerVariableDeclaration` already uses. Every write site (declaration,
  `for (;;)`, for-in and for-of heads) resolves the rule in that one place.

Reuse: `catchParameterIsRedeclared` (existing, now shares `bindingNames`),
`matchingVarBinding` (existing write path), `identifierWriteTarget` and
`assignmentTargetReference` (for-in and for-of heads already resolve through
the scope). No new lowering arm.

Refused, not miscompiled: a pattern declarator that names the parameter
outside a for-of head (its leaf writer, `moduleLeafBinder`, writes the
global), a function's `var arguments` under `catch (arguments)` (demoted, as
on main), a pattern parameter (an early error), and a `with` body inside a
script catch (storage refusal already in place).

Acceptance:

- The five `catch-redeclared-*` files pass, verified IR; no pass→not-pass in
  `annexB/language/{function-code,global-code,eval-code,statements/try}` and
  `language/statements/try` (987 files).
- Code quality: the rule lives next to `catchParameterIsRedeclared`, with one
  parameter helper shared by selection and lowering, and every write site
  resolves it through `matchingVarBinding`; no new lowering arm or per-site
  copy; ordinary-model and gc output unchanged.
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

After the review fixes and merging main 0e4c7c7c2a (base: 0e4c7c7c2a, head:
bf051cff8b plus this file; same runner, 2026-12-21):

| Selection | main 0e4c7c7c2a | this change |
| --- | --- | --- |
| `catch-redeclared-*` (5) | 0/5 | 5/5, all verified IR |
| 5 catch-redeclared + 8 C-catch-blockfn (13) | 0/13 | 5/13 (#8357 not merged yet) |
| Neighbours (987) | 822/987 | 827/987 |

The only status changes among the 987 are the five `catch-redeclared-*`
files. Two other files changed once, each by a compile timeout on a loaded
box (`global-code/switch-case-global-init.js` on base,
`global-code/if-stmt-else-decl-global-existing-non-enumerable-global-init.js`
on head); a re-run of both on both builds gave pass and fail on each, the
same as the other build.

JS-host output: the gc binaries of 252 sources are byte-identical between
0e4c7c7c2a and this change (the 241 Test262 files above plus eleven catch
redeclaration programs, among them the for-in heads, the mixed
identifier/pattern list and `catch (arguments)`).

After merging main cf1d8e8887 (2026-12-22, label `d22-catch`): all 13 files
of the table above pass, the five `catch-redeclared-*` and, with #8282 now on
main, the eight C-catch-blockfn. The conflict was in `matchingVarBinding`:
#8269 split its binding test out as `bodyVarBinding`, which body hoisting
also asks. The B.3.5 arm stays in `matchingVarBinding` and asks that helper
for a binding no function body marks, which a catch parameter's is. #8269
also models `var arguments`, but under `catch (arguments)` it keeps the
refusal here; whether the exclusion is still needed was not measured.

After merging main b8631823f1 (2026-12-22): `forInHead` asks
`matchingVarBinding` before the hoisted-var branch that main's #8325 gave an
initializer write, so the bare merge dropped `for (var k = init in o)`'s
initializer (three cases of `tests/issue-8325-for-in-initializer.test.ts`
failed). The write now stands once, before both branches, and reaches a
catch parameter too (one new row in the focused test, 19 cases).

Edition: `catch-redeclared-var-statement`, `-var-statement-captured` and
`-for-of-var` are ES5; `-for-in-var` and `-for-var` are ES2015.

Tests: `tests/issue-8299-catch-var-redeclaration.test.ts` (18 cases: script
and function code against Node, including for-in heads with and without a
prior script var and a list that mixes an identifier with a pattern; two
inverted assertions; the pattern refusal; and the two `catch (arguments)`
rows, which must keep the demotion and fail without the `arguments`
exclusion). Two root test files this change touches already failed on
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

Not covered:

- A closure that captures the catch parameter (a run-time abort before and
  after: `captures non-local binding`).
- A pattern declarator that names the parameter outside a for-of head, a
  pattern parameter (an early error) and a `with` body in a script catch
  (refused by name).
- A function's `var arguments` under `catch (arguments)` (demoted, as on
  main). With a `for (var arguments in o)` head instead, function code gives
  a wrong `typeof arguments` on main and here alike (probes, 2026-12-21);
  this change does not touch that path.
- [#8315](./8315-prepared-with-catch-redeclaration-crash.md): a catch
  redeclaration inside a `with` body in function code crashes the Prepared
  compiler (`reading 'inRecord'`), on main and here alike.

## Review

Fresh-context adversarial review of 24eaea64f6 (2026-12-21), findings and
resolutions:

- Q1 (major, fixed): B.3.5 was resolved by two mechanisms, one a dead guard
  in `bindUninitializedModuleVar` on the declaration path. `forInHead` now
  asks `matchingVarBinding` first, like `lowerVariableDeclaration`;
  `bindUninitializedModuleVar` is back to its original contract.
- Q2 (minor, fixed by Q1): the redundant identifier parameter is gone.
- Q3 (minor, fixed): `catchRedeclarationWritesParameter` replaces
  `resolvesToParameter`, asks the shared `simpleCatchParameter` once (no
  non-null assertion), and requires only the redeclaring declarators to be
  identifiers; `namesSimpleCatchParameter` uses the same helper.
- S1 (minor, fixed): `matchingVarBinding` leaves out `arguments`; two
  refusal rows cover it.
- S2 (pre-existing, filed): #8315.
