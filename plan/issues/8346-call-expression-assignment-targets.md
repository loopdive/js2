---
id: 8346
title: "A call expression as a sloppy assignment target throws a ReferenceError on the Prepared path (Annex B)"
status: done
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: assignment
goal: ir-full-coverage
sprint: current
related: [7354, 8113, 7377, 8392, 8393]
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/claude-es5"
---

# A call expression as a sloppy assignment target

Annex B "Runtime Errors for Function Call Assignment Targets" gives a
CallExpression in non-strict code the AssignmentTargetType web-compat where a
simple target is required: `f() = v`, `f() op= v`, `f()++`, `++f()`, and the
head of a for-in or for-of. There is no early error; evaluating the target
evaluates the call, and a ReferenceError follows at once: before the right-hand
side of `=`, before GetValue (so before `valueOf`) in `op=` and `++`, and after
the step's value in a loop head. A destructuring target stays an early error.

On the Prepared path (`TEST262_COMPILER_PATH=ir`) the seven files of
`annexB/language/expressions/assignmenttargettype/` abort in the closure that
holds the target: `unsupported ExpressionStatement shape` (`=`, `+=`, `++`),
`for-in head is not an identifier`, and `destructuring assignment target
CallExpression is not a name or a dynamic member` (the for-of head).

## Implementation Plan

Measured on main f7a235c5be (2026-12-21), local standalone IR run
(`TEST262_COMPILER_PATH=ir`, chunk-dynamic runner, quickjs eval engine,
`benchmarks/results/cat-base-results-cat-base.jsonl`): 0/7 pass, with the
three refusals above. All seven are the cluster C-call-assign-target; six are
ES5 shapes, `callexpression-as-for-of-lhs.js` is ES2015.

Structure:

- New `src/ir/bindings/call-assignment-target.ts` owns the rule, beside
  `assignment-statement-shape.ts`:
  - `webCompatCallTarget(target, cx)`: the CallExpression production (not an
    optional chain, `ts.isOptionalChain`, so neither `f?.()` nor `a?.b()`;
    not `super(...)` or `import(...)`) in code the lane knows to be
    non-strict (`functionCodeStrict === false`) on the Prepared lane
    (`onPreparedDynamicLane`); `null` for any other target.
  - `lowerCallTargetReferenceError(call, position, cx)`: evaluates the call
    as a discarded expression and throws through `throwRealmError`
    (`%ReferenceError%`), the throw the unresolvable read already uses; the
    `position` (`assignment`, `prefix`, `postfix`, `for-loop`) names the
    message, the texts V8 uses.
  - `lowerWebCompatCallTarget(target, position, cx)`: both, for the
    expression arms; `null` for any other target.
- `src/ir/from-ast.ts` asks that module from every simple-target position, in
  the arm that already answers "any other target":
  - `=`: `lowerAssignmentValue`'s last arm (the `null` of a non-pattern
    target becomes the call target's answer).
  - `op=`, `++`, `--`: `lowerMemberCompound` becomes `lowerNonNameCompound`,
    the one non-identifier arm both `lowerCompoundTarget` and
    `lowerUpdateTarget` already share, so statement and value positions of
    all three operators take the rule from one place.
  - for-of: `forOfHeadStore`'s non-declaration head, next to the pattern and
    the reference arms.
  - for-in: `forInHead` answers a `kind: "call"` head (`ForInHead` becomes a
    `kind`-discriminated union of the name head and the call head), and
    `forInKeyStore` (the shape of `forOfHeadStore`) narrows it once into the
    live branch's key store: the name's write, or the call's ReferenceError.
- No new runtime body, builtin or backend change.

Reuse: `stripParens`, `onPreparedDynamicLane`, `throwRealmError`,
`lowerDiscardedExpression` (statement-position call lowering, so a void callee
is legal), the dynamic for-in and for-of loops. The destructuring arm
(`assignmentTargetReference`) is left as it is: a call there is not
web-compat.

Refused, not miscompiled: a call inside a destructuring pattern stays the
IR refusal it is. Strict code, optional calls, `super(...)`, `import(...)`
and logical assignment (`&&=`, `||=`, `??=`) are early errors of
`src/compiler/early-errors` (`isCallExpressionTarget`) where that pass runs;
the predicate states the same production and strictness itself, because a
multi-source `allowJs` compile skips the pass unless asked
(`runEarlyErrorsOnAllowJs`), and refuses them as before.

`loc-budget-allow` (2026-12-21, restated 2026-12-22): `src/ir/from-ast.ts`
grows by 49 lines: the five dispatch sites (`=`, the shared `op=`/`++`/`--`
arm, the for-of head, the for-in head kind and its loop step), the three-line
host adapter, the position threaded through the compound arm, and
`forInKeyStore` (the review's F4: the loop step's key store as its own
function, the shape of `forOfHeadStore`); the rule itself lives in the new
module. Splitting the dispatch out of the arms that own the other targets
would copy their shape, not shorten the file.

Acceptance:

- The seven `assignmenttargettype/callexpression*.js` and
  `cover-callexpression-and-asyncarrowhead.js` files pass, verified IR; no
  pass→not-pass in the 410 neighbours (`.tmp/neighbours2.txt` of the run):
  `annexB/language/expressions/**`, the top level of
  `language/expressions/assignment` and `language/statements/for-in`, all of
  `language/expressions/{postfix-increment,prefix-increment}`, and a stride
  sample of `language/expressions/{compound-assignment,assignmenttargettype}`
  and the top level of `language/statements/for-of` (every 10th, 8th and 6th
  file).
- Code quality: one module holds the predicate and the throw; every target
  position asks it from its existing "any other target" arm, no arm copies
  the evaluation order; `src/ir/from-ast.ts` grows by the dispatch lines
  only (the grant above); ordinary-pipeline and JS-host output unchanged (the
  rule is gated on the Prepared lane).
- A focused test runs each shape against Node first, with inverted assertions
  as negative controls, and checks the evaluation order (`valueOf` and the
  right-hand side are not reached).

## Results

Local standalone runs on the IR path (`TEST262_COMPILER_PATH=ir`,
chunk-dynamic runner, quickjs eval engine, `COMPILER_POOL_SIZE=2`),
2026-12-21; base is main f7a235c5be, head the branch before the merge of
main.

| Set | Base | Head |
| --- | --- | --- |
| 7 targets (`assignmenttargettype/callexpression*.js`, `cover-callexpression-and-asyncarrowhead.js`) | 0/7 (`cat-base-results-cat-base.jsonl`) | 7/7 (`cat-head-results-cat-head.jsonl`) |
| 410 neighbours (`.tmp/neighbours2.txt`) | 315 pass, 34 fail, 53 compile_error, 8 compile_timeout (`nb2-base-results-nb2-base.jsonl`) | 323 pass, 28 fail, 53 compile_error, 6 compile_timeout (`nb2-head-results-nb2-head.jsonl`) |

pass→not-pass: none. not-pass→pass: the seven targets and
`language/statements/for-of/Array.prototype.Symbol.iterator.js`
(`compile_timeout` on the loaded box in the base run, not a change of this
PR).

Prepared byte identity (`scripts/prepared-byte-identity.mts --to 80`, base
worktree against head): the 80 outputs are identical. The rule is gated on
the Prepared lane (`onPreparedDynamicLane`), so the ordinary pipeline and the
JS-host output are unchanged by construction.

Unit test `tests/issue-8346-call-assignment-target.test.ts`: 28 tests pass
(15 shapes under Node and on the Prepared path with the evaluation order
checked, an empty iteration, a function named `async`, two inverted
assertions, the strict-code early error, the destructuring refusal, and the
production and strictness predicate on parsed targets).

Not in this PR: the strict-code call target reaches the IR only where the
early-error pass is skipped (a multi-source `allowJs` compile without
`enforceJsEarlyErrors`); the predicate refuses it there as before, verified
on the predicate, not through such a compile.

### Review (2026-12-22)

Fresh-context adversarial review of the diff against the plan, eight
findings, each fixed or rebutted on the branch:

- F1 (major, fixed): `webCompatCallTarget` tested `call.questionDotToken`,
  which is undefined when the `?.` sits on the callee (`a?.b() = v`), so an
  OptionalExpression passed as the web-compat production; only an unrelated
  refusal later in call lowering kept it from compiling. Now
  `!ts.isOptionalChain(call)` (the flag is on every link, the final call
  included); `a?.b() = 1` (not web-compat) and `(a?.b)() = 1` (a plain
  CallExpression, web-compat) are in the predicate table. The early-error
  pass has the same hole (`hasOptionalChain` does not recurse through a
  call's callee): #8392.
- F2 (minor, pre-existing, issue filed): inside `with { try { ... } catch }`
  the shapes compile and trap where main refused them; the control without a
  call target (`with (s) { try { f(); throw new ReferenceError() } catch {} }`)
  traps on main too, so the defect is the with+try lowering: #8393. No guard
  added here (a branch for another module's defect).
- F3 (fixed): one answer convention, `null`, for "any other target" in the
  predicate and both lowerings.
- F4 (fixed): `ForInHead` carries `kind: "name" | "call"`; `forInKeyStore`
  narrows it once and the loop step calls the returned store, as
  `forOfHeadStore` does for for-of.
- F5 (fixed): `lowerAssignmentValue` decides the pattern arm and the call
  arm separately.
- F6 (fixed): the message follows the position (V8's texts, verified against
  Node in the unit test for all 15 shapes).
- F7 (fixed): block-bodied for-of arm; module header trimmed to the rule and
  a pointer.
- F8 (none): the reviewer's own measurements (57 ES5 probes against Node,
  426-file test262 sample base 306 / head 314 pass, no pass→not-pass,
  ordinary-pipeline byte identity on 279 samples) are recorded in the PR
  body.

### Merge of main b8631823f1 (2026-12-22)

#8325 (Annex B for-in initializers) changed `forInHead` too. The `kind`
union now is main's `ForInHead<Target>` in `src/ir/bindings/for-in-lexical.ts`
(no second type in `src/ir/from-ast.ts`), and the hoisted `var` head runs
main's initializer before it answers its `kind: "name"` head.
