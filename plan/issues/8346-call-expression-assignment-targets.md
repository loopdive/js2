---
id: 8346
title: "A call expression as a sloppy assignment target throws a ReferenceError on the Prepared path (Annex B)"
status: done
created: 2026-12-21
updated: 2026-12-21
completed: 2026-12-21
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: assignment
goal: ir-full-coverage
sprint: current
related: [7354, 8113, 7377]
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
    optional call, `super(...)` or `import(...)`) in code the lane knows to be
    non-strict (`functionCodeStrict === false`) on the Prepared lane
    (`onPreparedDynamicLane`); `undefined` for any other target.
  - `lowerCallTargetReferenceError(call, cx)`: evaluates the call as a
    discarded expression and throws through `throwRealmError`
    (`%ReferenceError%`), the throw the unresolvable read already uses.
  - `lowerWebCompatCallTarget(target, cx)`: both, for the expression arms;
    `null` for any other target.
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
  - for-in: `forInHead` answers a `call` head (`ForInHead` becomes a union of
    the name head and the call head), and the loop's live branch evaluates
    it where the name heads write their key.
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

`loc-budget-allow` (2026-12-21): `src/ir/from-ast.ts` grows by 30 lines, the
five dispatch sites (`=`, the shared `op=`/`++`/`--` arm, the for-of head, the
for-in head kind and its loop step) and the three-line host adapter; the rule
itself lives in the new module. Splitting the dispatch out of the arms that
own the other targets would copy their shape, not shorten the file.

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
